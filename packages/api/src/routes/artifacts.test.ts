import { describe, expect, test } from 'bun:test'
import { NO_ORG_LIMITS } from '../lib/limits'
import { and, eq, getTableColumns, sql } from 'drizzle-orm'
import {
  apiKeys,
  artifacts,
  attachments,
  auditLog,
  idempotencyKeys,
  pins,
  recentOpens,
  shares,
  users,
  versions,
} from '../db/schema'
import { SYSTEM_ACTOR } from '../db/actor'
import { seedArtifact, seedAttachment, seedLinkShare, seedMember, seedShare, seedVersion } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { contentKey, PURGE_CLAIMED, putContent } from '../lib/storage'
import { purgeDueArtifacts, TRASH_RETENTION_MS } from '../lib/trash'
import { batchAll } from '../lib/d1'
import { RECENT_OPEN_THROTTLE_MS, RECENT_OPENS_KEEP } from '../lib/recent-opens'
import { insertArtifactStatement } from './artifacts'
import { NOW, ORIGIN, routeFixture } from './artifacts.fixture.test'

const read = ['artifacts:read'] as const
const write = ['artifacts:read', 'artifacts:write'] as const
const key = { 'Idempotency-Key': 'example-retry' }
const list = async (response: Response) => {
  expect(response.status).toBe(200)
  return (await response.json()).items
}
const expectHidden = async (response: Response) => {
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual(NOT_FOUND_BODY)
}

describe('artifact route permissions', () => {
  // Cases cover every route on the real route modules against the same seeded cast.
  const people = [
    'viewer',
    'commenter',
    'editor',
    'owner',
    'admin',
    'outsider',
    'read-key',
    'write-key',
    'delete-key',
    'oauth',
    'guest',
  ] as const
  const cases = [
    ['GET', '/artifacts/:live', undefined, [200, 200, 200, 200, 404, 404, 200, 200, 403, 200, 200]],
    ['GET', '/artifacts', undefined, [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200]],
    ['GET', '/trash', undefined, [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200]],
    ['POST', '/artifacts', { kind: 'doc' }, [201, 201, 201, 201, 201, 404, 403, 201, 403, 201, 403]],
    [
      'PATCH',
      '/artifacts/:live',
      { title: 'New', metaRev: 0 },
      [403, 403, 403, 200, 404, 404, 403, 200, 403, 200, 403],
    ],
    ['DELETE', '/artifacts/:live', undefined, [403, 403, 403, 200, 404, 404, 403, 403, 200, 403, 403]],
    ['POST', '/artifacts/:gone/restore', undefined, [404, 404, 404, 200, 404, 404, 403, 403, 200, 403, 404]],
    ['POST', '/artifacts/:live/duplicate', undefined, [201, 201, 201, 201, 404, 404, 403, 201, 403, 201, 422]],
    ['PUT', '/artifacts/:live/star', undefined, [200, 200, 200, 200, 404, 404, 403, 200, 403, 200, 200]],
    ['DELETE', '/artifacts/:live/star', undefined, [200, 200, 200, 200, 404, 404, 403, 200, 403, 200, 200]],
    ['PUT', '/artifacts/:live/pin', undefined, [200, 200, 200, 200, 404, 404, 403, 200, 403, 200, 200]],
    ['DELETE', '/artifacts/:live/pin', undefined, [200, 200, 200, 200, 404, 404, 403, 200, 403, 200, 200]],
    // 読める人は 204。書くのはセッションだけ（鍵・OAuth は 204 で、行は増えない）。
    ['PUT', '/artifacts/:live/opened', undefined, [204, 204, 204, 204, 404, 404, 204, 204, 403, 204, 204]],
    [
      'PUT',
      '/artifacts/:live/page-width',
      { pageWidth: 'wide' },
      [403, 403, 200, 200, 404, 404, 403, 200, 403, 200, 403],
    ],
    ['DELETE', '/trash/:gone', undefined, [404, 404, 404, 202, 404, 404, 403, 403, 403, 403, 404]],
  ] as const
  for (const [method, template, body, statuses] of cases) {
    describe(`${method} ${template}`, () => {
      for (const [i, who] of people.entries()) {
        test(who, async () => {
          const t = await routeFixture()
          const person =
            who === 'read-key'
              ? await t.apiKey([...read])
              : who === 'write-key'
                ? await t.apiKey([...write])
                : who === 'delete-key'
                  ? await t.apiKey(['artifacts:delete'])
                  : who === 'oauth'
                    ? await t.oauth([...write])
                    : who === 'guest'
                      ? t.cast.guestViewer
                      : t.cast[who]
          const path = template.replace(':live', t.cast.doc).replace(':gone', t.cast.trashed)
          const response = await t.request(
            method,
            path,
            template === '/artifacts' && body ? { ...body, orgId: t.cast.orgId } : body,
            person,
          )
          expect(response.status).toBe(statuses[i])
          if (response.status === 404) expect(await response.json()).toEqual(NOT_FOUND_BODY)
          if (template === '/artifacts' && method === 'GET') {
            const items = (await response.json()).items
            expect(items.map((entry: { id: string }) => entry.id)).toEqual(
              ['viewer', 'commenter', 'editor', 'owner', 'read-key', 'write-key', 'oauth', 'guest'].includes(who)
                ? [t.cast.doc]
                : [],
            )
          }
          if (template === '/trash' && method === 'GET') {
            expect((await response.json()).items.map((entry: { id: string }) => entry.id)).toEqual(
              who === 'owner' || who === 'delete-key' ? [t.cast.trashed] : [],
            )
          }
        })
      }
    })
  }

  test('an inaccessible and a missing id have identical bodies on each named route', async () => {
    const t = await routeFixture()
    for (const [method, template, body] of cases.filter(([, path]) => path.includes(':'))) {
      for (const id of [template.includes(':gone') ? t.cast.trashed : t.cast.doc, 'missing']) {
        await expectHidden(await t.request(method, template.replace(/:(live|gone)/, id), body, t.cast.outsider))
      }
    }
  })
})

describe('artifact list and detail', () => {
  test('an owner whose name is blank is listed with no name, never the email (SPEC 6.1)', async () => {
    const t = await routeFixture()
    await t.db.update(users).set({ name: '   ' }).where(eq(users.id, t.cast.owner))
    const rows = await list(await t.request('GET', '/artifacts'))
    const mine = rows.find((r: { id: string }) => r.id === t.cast.doc)
    expect(mine.owner.name).toBeNull()
    expect(JSON.stringify(rows)).not.toContain('@example.com')
  })

  test('role, owner, version, folder and URL have the same shape on detail and feed', async () => {
    const t = await routeFixture()
    await t.db.update(artifacts).set({ folderId: t.folder }).where(eq(artifacts.id, t.cast.doc))
    const [row] = await list(await t.request('GET', '/artifacts'))
    expect(row).toMatchObject({
      id: t.cast.doc,
      orgId: t.cast.orgId,
      role: 'owner',
      kind: 'doc',
      owner: { id: t.cast.owner },
      folderId: t.folder,
      currentVersion: 0,
      metaRev: 0,
      sharing: 'shared',
      pinned: false,
      url: `${ORIGIN}/d/${t.cast.doc}`,
    })
    // 一覧の行だけが、下見の番号 `previewRev` と、項目のプロジェクト `project`（T3c）を持つ（1件の読みと MCP には入れない）。
    // ほかは同じ形。
    const { previewRev, project, ...rowWithoutPreview } = row
    expect(previewRev).toBeNull()
    expect(project).toEqual({ id: t.folder, name: t.folder, shared: false })
    expect(await (await t.request('GET', `/artifacts/${t.cast.doc}`)).json()).toEqual(rowWithoutPreview)
    const [guest] = await list(await t.request('GET', '/artifacts', undefined, t.cast.guestViewer))
    expect(guest).toMatchObject({ folderId: null, role: 'viewer' })
    expect(guest).not.toHaveProperty('sharing')
    expect(
      await list(await t.request('GET', `/artifacts?folderId=${t.folder}`, undefined, t.cast.guestViewer)),
    ).toEqual([])
    expect(await list(await t.request('GET', '/artifacts?folderId=none', undefined, t.cast.guestViewer))).toEqual([])
  })

  // fix 5（SPEC v03 の T1-5b の決め）: 見られる人は4値。広いほうを返す。期限切れ・取り消しの共有は数えない。
  test('who can see it has four values for the owner: private, shared (named people), org, link', async () => {
    const t = await routeFixture()
    const make = () => seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const [alone, named, org, linked, orgAndNamed, stale] = [
      await make(),
      await make(),
      await make(),
      await make(),
      await make(),
      await make(),
    ]
    const by = t.cast.owner
    await seedShare(t.db, { artifactId: named, createdBy: by, userId: t.cast.viewer })
    await seedShare(t.db, { artifactId: org, createdBy: by, orgId: t.cast.orgId })
    await seedLinkShare(t.db, { artifactId: linked, createdBy: by })
    await seedShare(t.db, { artifactId: linked, createdBy: by, orgId: t.cast.orgId })
    await seedShare(t.db, { artifactId: orgAndNamed, createdBy: by, orgId: t.cast.orgId })
    await seedShare(t.db, { artifactId: orgAndNamed, createdBy: by, userId: t.cast.viewer })
    // 取り消した組織あて・期限の切れたリンクは数えない（残るのは指名だけ）。
    await seedShare(t.db, { artifactId: stale, createdBy: by, orgId: t.cast.orgId, revokedAt: NOW - 1 })
    await seedLinkShare(t.db, { artifactId: stale, createdBy: by, expiresAt: NOW - 1 })
    await seedShare(t.db, { artifactId: stale, createdBy: by, userId: t.cast.viewer })
    const rows = await list(await t.request('GET', '/artifacts?limit=100'))
    const sharing = (id: string) => rows.find((r: { id: string }) => r.id === id)?.sharing
    expect([alone, named, org, linked, orgAndNamed, stale].map(sharing)).toEqual([
      'private',
      'shared',
      'org',
      'link',
      'org',
      'shared',
    ])
    // 1件の読みも同じ。持ち主でない人には返さない。
    expect((await (await t.request('GET', `/artifacts/${org}`)).json()).sharing).toBe('org')
    const asMember = await (await t.request('GET', `/artifacts/${org}`, undefined, t.cast.member)).json()
    expect(asMember).not.toHaveProperty('sharing')
  })

  test('search keeps %, _ and Japanese literal, looks in titles and honors authorization', async () => {
    const t = await routeFixture()
    const make = (title: string, ownerId = t.cast.owner) => seedArtifact(t.db, { orgId: t.cast.orgId, ownerId, title })
    const visible = await make('東京 50%_完了')
    await make('東京 50XX完了')
    await make('東京 50%_完了', t.cast.editor)
    await make('Case Match')
    for (const q of ['%', '_', '東京 50%_', '完了']) {
      const items = await list(await t.request('GET', `/artifacts?q=${encodeURIComponent(q)}`))
      expect(items.map((item) => item.id)).toEqual(q === '完了' ? expect.arrayContaining([visible]) : [visible])
      expect(items.length).toBe(q === '完了' ? 2 : 1)
    }
    expect((await list(await t.request('GET', '/artifacts?q=case'))).map((item) => item.title)).toEqual(['Case Match'])
    expect(await list(await t.request('GET', '/artifacts?q=東京', undefined, t.cast.admin))).toEqual([])
  })

  test('revocation immediately hides shared detail, search and pinned rows', async () => {
    const t = await routeFixture()
    const as = t.cast.viewer
    const path = `/artifacts/${t.cast.doc}`
    expect((await t.request('PUT', `${path}/pin`, undefined, as)).status).toBe(200)
    expect((await list(await t.request('GET', '/artifacts?filter=pinned', undefined, as))).length).toBe(1)
    await t.db
      .update(shares)
      .set({ revokedAt: NOW })
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, as)))
    await expectHidden(await t.request('GET', path, undefined, as))
    await expectHidden(await t.request('DELETE', `${path}/pin`, undefined, as))
    expect(await list(await t.request('GET', '/artifacts?filter=pinned', undefined, as))).toEqual([])
    expect(await list(await t.request('GET', `/artifacts?q=${t.cast.doc}`, undefined, as))).toEqual([])
    expect(await t.db.select().from(pins)).toHaveLength(1)
  })

  test('expired shares, org removal and a stopped guest do not appear in search', async () => {
    const t = await routeFixture()
    const title = '期限切れ限定'
    const id = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, title })
    await seedShare(t.db, {
      artifactId: id,
      role: 'viewer',
      userId: t.cast.viewer,
      createdBy: t.cast.owner,
      expiresAt: NOW,
    })
    await seedShare(t.db, { artifactId: id, role: 'commenter', userId: t.cast.removed, createdBy: t.cast.owner })
    for (const person of [t.cast.viewer, t.cast.removed, t.cast.guestNoShare]) {
      expect(
        await list(await t.request('GET', `/artifacts?q=${encodeURIComponent(title)}`, undefined, person)),
      ).toEqual([])
    }
  })

  test('shared tab deduplicates direct and org grants and uses the highest role', async () => {
    const t = await routeFixture()
    await seedShare(t.db, { artifactId: t.cast.doc, orgId: t.cast.orgId, role: 'viewer', createdBy: t.cast.owner })
    const path = '/artifacts?filter=shared'
    expect(await list(await t.request('GET', path))).toEqual([])
    expect(await list(await t.request('GET', path, undefined, t.cast.editor))).toMatchObject([
      { id: t.cast.doc, role: 'editor' },
    ])
    await t.db
      .update(shares)
      .set({ revokedAt: NOW })
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, t.cast.editor)))
    expect(await list(await t.request('GET', path, undefined, t.cast.editor))).toMatchObject([
      { id: t.cast.doc, role: 'viewer' },
    ])
    expect(await list(await t.request('GET', path, undefined, t.cast.guestNoShare))).toEqual([])
  })

  for (const sort of ['updated', 'created', 'title']) {
    test(`paging by ${sort} is stable across ties, with no gaps or duplicates`, async () => {
      const t = await routeFixture()
      const orgId = t.cast.orgId
      const expected = []
      for (let i = 0; i < 7; i++) {
        expected.push(
          await seedArtifact(t.db, {
            orgId,
            ownerId: t.cast.owner,
            kind: 'board',
            title: '同じ題',
            createdAt: NOW,
            updatedAt: NOW,
          }),
        )
      }
      await seedArtifact(t.db, { orgId, ownerId: t.cast.editor, kind: 'board', title: '同じ題', updatedAt: NOW })
      const path = `/artifacts?kind=board&sort=${sort}&orgId=${orgId}&limit=2`
      const actual = []
      let cursor: string | null = null
      for (let page = 0; page < 4; page++) {
        const response = await t.request('GET', path + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''))
        expect(response.status).toBe(200)
        const body = await response.json()
        expect(body.items).toHaveLength(page === 3 ? 1 : 2)
        actual.push(...body.items.map((item) => item.id))
        cursor = body.nextCursor
      }
      const ordered = expected.sort()
      expect(actual).toEqual(sort === 'title' ? ordered : ordered.reverse())
      expect(cursor).toBeNull()
    })
  }

  test('more than 100 shared IDs do not exceed the D1 bind cap or duplicate results', async () => {
    const t = await routeFixture()
    for (let i = 0; i < 115; i++) {
      const artifactId = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, title: 'batch-seam' })
      await seedShare(t.db, { artifactId, userId: t.cast.viewer, role: 'viewer', createdBy: t.cast.owner })
    }
    t.db.resetCounters()
    const response = await t.request('GET', '/artifacts?q=batch-seam&limit=100', undefined, t.cast.viewer)
    expect(response.status).toBe(200)
    const { items, nextCursor } = await response.json()
    expect(new Set(items.map((item) => item.id)).size).toBe(100)
    expect(nextCursor).toBeString()
    expect(t.db.counters).toMatchObject({ batches: 0, loose: 1 })
    expect(t.db.peakBinds()).toBeLessThan(100)
  })
})

describe('artifact writes', () => {
  test('same key returns one creation and one audit row, including overlapping requests', async () => {
    const t = await routeFixture()
    const body = { kind: 'doc', title: 'First' }
    const [a, b] = await Promise.all([
      t.request('POST', '/artifacts', body, t.cast.owner, key),
      t.request('POST', '/artifacts', { title: 'First', kind: 'doc' }, t.cast.owner, key),
    ])
    expect([a.status, b.status]).toEqual([201, 201])
    const result = await a.json()
    expect(await b.json()).toEqual(result)
    expect([a, b].filter((response) => response.headers.get('Idempotent-Replayed') === 'true')).toHaveLength(1)
    expect(await t.db.select().from(artifacts).where(eq(artifacts.title, 'First'))).toHaveLength(1)
    const audit = await t.db.select().from(auditLog).where(eq(auditLog.targetId, result.id))
    expect(audit).toMatchObject([
      { action: 'artifact.create', actorVia: 'session', actorUserId: t.cast.owner, detail: { kind: 'doc' } },
    ])
    expect(JSON.stringify(audit)).not.toContain('First')
  })

  test('same key with a different body is refused even while the first request runs', async () => {
    const t = await routeFixture()
    const responses = await Promise.all([
      t.request('POST', '/artifacts', { kind: 'doc', title: 'A' }, t.cast.owner, key),
      t.request('POST', '/artifacts', { kind: 'doc', title: 'B' }, t.cast.owner, key),
    ])
    expect(responses.map((r) => r.status).sort()).toEqual([201, 422])
    expect(await responses.find((r) => r.status === 422)?.json()).toMatchObject({ error: 'idempotency_key_reused' })
    expect(await t.db.select().from(auditLog)).toHaveLength(1)
  })

  test('keys are scoped to the account and credential; a revoked credential cannot replay', async () => {
    const t = await routeFixture()
    const body = { kind: 'doc' }
    const writer = await t.apiKey([...write])
    const another = await t.apiKey([...write])
    const first = await t.request('POST', '/artifacts', body, writer, key)
    expect(first.status).toBe(201)
    expect((await t.request('POST', '/artifacts', body, another, key)).status).toBe(422)
    expect((await t.request('POST', '/artifacts', body, t.cast.editor, key)).status).toBe(201)
    await t.db.update(apiKeys).set({ revokedAt: NOW }).where(eq(apiKeys.id, writer.credentialId))
    expect((await t.request('POST', '/artifacts', body, writer, key)).status).toBe(401)
  })

  test('title compare-and-set refuses a stale update, audits and notifies once', async () => {
    const t = await routeFixture()
    const path = `/artifacts/${t.cast.doc}`
    const first = await t.request('PATCH', path, { metaRev: 0, title: '最初の変更' })
    expect(first.status).toBe(200)
    const winner = await first.json()
    const stale = await t.request('PATCH', path, { metaRev: 0, title: 'もう一方' })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'meta_rev_conflict', current: { metaRev: 1 } })
    expect(t.notices).toEqual([{ id: t.cast.doc, notice: { kind: 'title-changed', title: winner.title, metaRev: 1 } }])
    expect(await t.db.select().from(auditLog)).toMatchObject([{ action: 'artifact.rename', detail: { metaRev: 1 } }])
  })

  test('move is owner-only and within the same organization; clearing a folder advances the revision', async () => {
    const t = await routeFixture()
    const path = `/artifacts/${t.cast.doc}`
    const foreign = await t.request('PATCH', path, { metaRev: 0, folderId: t.otherFolder })
    const absent = await t.request('PATCH', path, { metaRev: 0, folderId: 'missing' })
    expect(foreign.status).toBe(422)
    expect(await foreign.json()).toEqual(await absent.json())
    expect((await t.request('PATCH', path, { metaRev: 0, folderId: t.folder }, t.cast.editor)).status).toBe(403)
    expect(await (await t.request('PATCH', path, { metaRev: 0, folderId: t.folder })).json()).toMatchObject({
      folderId: t.folder,
      metaRev: 1,
    })
    expect(await (await t.request('PATCH', path, { metaRev: 1, folderId: null })).json()).toMatchObject({
      folderId: null,
      metaRev: 2,
    })
    expect(t.notices).toEqual([])
    expect(await t.db.select().from(auditLog)).toMatchObject([{ action: 'artifact.move' }, { action: 'artifact.move' }])
  })

  test('trash and restore replay, notify, and retain a single audit row per change', async () => {
    const t = await routeFixture()
    const path = `/artifacts/${t.cast.doc}`
    const first = await t.request('DELETE', path, undefined, t.cast.owner, key)
    expect(first.status).toBe(200)
    const firstBody = await first.json()
    expect(firstBody).toEqual({
      id: t.cast.doc,
      deletedAt: new Date(NOW).toISOString(),
      purgeAt: new Date(NOW + TRASH_RETENTION_MS).toISOString(),
    })
    expect(await (await t.request('DELETE', path, undefined, t.cast.owner, key)).json()).toEqual(firstBody)
    await expectHidden(await t.request('GET', path))
    expect(await list(await t.request('GET', `/artifacts?q=${t.cast.doc}`))).toEqual([])
    const restore = await t.request('POST', `${path}/restore`, {}, t.cast.owner, key)
    expect(restore.status).toBe(200)
    expect(await (await t.request('POST', `${path}/restore`, undefined, t.cast.owner, key)).json()).toEqual(
      await restore.json(),
    )
    expect((await t.request('GET', path)).status).toBe(200)
    expect(t.notices.map(({ notice }) => notice.kind)).toEqual(['trashed', 'restored'])
    expect((await t.db.select().from(auditLog)).map(({ action }) => action)).toEqual([
      'artifact.trash',
      'artifact.restore',
    ])
  })

  test('pins are per user, deduplicated, newest pin first and keep working after a title change', async () => {
    const t = await routeFixture()
    const older = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, updatedAt: NOW - 500 })
    for (const id of [t.cast.doc, t.cast.doc, older]) {
      expect(await (await t.request('PUT', `/artifacts/${id}/pin`)).json()).toEqual({ id, pinned: true })
      t.clock.now += 10
    }
    expect(await t.db.select().from(pins)).toHaveLength(2)
    expect(await list(await t.request('GET', '/artifacts?filter=pinned'))).toMatchObject([
      { id: older, pinned: true },
      { id: t.cast.doc, pinned: true },
    ])
    expect((await list(await t.request('GET', '/artifacts', undefined, t.cast.viewer)))[0].pinned).toBe(false)
    await t.request('PATCH', `/artifacts/${t.cast.doc}`, { metaRev: 0, title: 'changed' })
    expect((await list(await t.request('GET', '/artifacts?filter=pinned'))).map((item) => item.id)).toEqual([
      older,
      t.cast.doc,
    ])
    for (let i = 0; i < 2; i++) {
      expect(await (await t.request('DELETE', `/artifacts/${older}/pin`)).json()).toEqual({ id: older, pinned: false })
    }
  })

  test('stars (SPEC_projects T1): a retry whose stored answer still names the old action artifact.pin replays with 200', async () => {
    const t = await routeFixture()
    const path = `/artifacts/${t.cast.doc}/pin`
    const first = await t.request('PUT', path, undefined, t.cast.owner, key)
    expect(first.status).toBe(200)
    // 前の版が覚えた答えの形にする（権限の名前が前のまま）。
    const [row] = await t.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key['Idempotency-Key']))
    const stored = row.responseBody as { access: { action: string } }
    expect(stored.access.action).toBe('artifact.star')
    await t.db
      .update(idempotencyKeys)
      .set({ responseBody: { ...stored, access: { ...stored.access, action: 'artifact.pin' } } })
      .where(eq(idempotencyKeys.key, key['Idempotency-Key']))
    const again = await t.request('PUT', path, undefined, t.cast.owner, key)
    expect(again.status).toBe(200)
    expect(again.headers.get('Idempotent-Replayed')).toBe('true')
    expect(await again.json()).toEqual(await first.json())
  })

  test('stars (SPEC_projects T1): /star and the old /pin write the same row; filter=starred and the old filter=pinned list the same, newest star first', async () => {
    const t = await routeFixture()
    const older = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, updatedAt: NOW - 500 })
    expect(await (await t.request('PUT', `/artifacts/${t.cast.doc}/star`)).json()).toEqual({
      id: t.cast.doc,
      starred: true,
    })
    t.clock.now += 10
    // 前の道は、前の答えの言葉のまま。同じ表（pins）の同じ行に書く。
    expect(await (await t.request('PUT', `/artifacts/${older}/pin`)).json()).toEqual({ id: older, pinned: true })
    expect(await (await t.request('PUT', `/artifacts/${older}/star`)).json()).toEqual({ id: older, starred: true })
    expect(await t.db.select().from(pins)).toHaveLength(2)
    const starred = await list(await t.request('GET', '/artifacts?filter=starred'))
    expect(starred).toMatchObject([
      { id: older, starred: true, pinned: true },
      { id: t.cast.doc, starred: true, pinned: true },
    ])
    expect(starred[0].starredAt).toBe(starred[0].pinnedAt)
    expect((await list(await t.request('GET', '/artifacts?filter=pinned'))).map((item) => item.id)).toEqual(
      starred.map((item) => item.id),
    )
    expect((await list(await t.request('GET', '/artifacts', undefined, t.cast.viewer)))[0].starred).toBe(false)
    // 外すのも、どちらの道でもよい。
    expect(await (await t.request('DELETE', `/artifacts/${older}/star`)).json()).toEqual({ id: older, starred: false })
    expect(await (await t.request('DELETE', `/artifacts/${t.cast.doc}/pin`)).json()).toEqual({
      id: t.cast.doc,
      pinned: false,
    })
    expect(await t.db.select().from(pins)).toHaveLength(0)
    expect(await list(await t.request('GET', '/artifacts?filter=starred'))).toEqual([])
  })

  test('recent opens: newest first, per user and org, throttled, and only for sessions', async () => {
    const t = await routeFixture()
    const older = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    await seedMember(t.db, t.cast.otherOrgId, t.cast.owner)
    const elsewhere = await seedArtifact(t.db, { orgId: t.cast.otherOrgId, ownerId: t.cast.owner })
    const recent = async (query = '', as: string = t.cast.owner) =>
      (await list(await t.request('GET', `/artifacts?filter=recent${query}`, undefined, as))).map(
        (item: { id: string }) => item.id,
      )
    expect(await recent()).toEqual([])
    for (const id of [older, t.cast.doc, elsewhere]) {
      expect((await t.request('PUT', `/artifacts/${id}/opened`)).status).toBe(204)
      t.clock.now += RECENT_OPEN_THROTTLE_MS
    }
    expect(await recent(`&orgId=${t.cast.orgId}`)).toEqual([t.cast.doc, older])
    expect(await recent(`&orgId=${t.cast.otherOrgId}`)).toEqual([elsewhere])
    const [first] = await list(await t.request('GET', `/artifacts?filter=recent&orgId=${t.cast.orgId}`))
    expect(first.openedAt).toBe(new Date(NOW + RECENT_OPEN_THROTTLE_MS).toISOString())
    // 間が空いた開き直しは時刻を進めて先頭へ。すぐの開き直しは、時刻を進めない（間引き）。
    t.clock.now += 1
    await t.request('PUT', `/artifacts/${older}/opened`)
    const before = await t.db.select().from(recentOpens).where(eq(recentOpens.artifactId, older))
    expect(before[0].openedAt).toBe(t.clock.now)
    t.clock.now += 1
    await t.request('PUT', `/artifacts/${older}/opened`)
    expect((await t.db.select().from(recentOpens).where(eq(recentOpens.artifactId, older)))[0].openedAt).toBe(
      t.clock.now - 1,
    )
    expect(await recent(`&orgId=${t.cast.orgId}`)).toEqual([older, t.cast.doc])
    // 人ごと。ほかの人の一覧には出ない。鍵と OAuth の読みは書かない。
    expect(await recent('', t.cast.viewer)).toEqual([])
    for (const person of [await t.apiKey([...read], t.cast.viewer), await t.oauth([...write], t.cast.viewer)]) {
      expect((await t.request('PUT', `/artifacts/${t.cast.doc}/opened`, undefined, person)).status).toBe(204)
    }
    expect(await t.db.select().from(recentOpens).where(eq(recentOpens.userId, t.cast.viewer))).toEqual([])
    // ごみ箱の中のものは開けない（404）し、一覧からも消える。
    await expectHidden(await t.request('PUT', `/artifacts/${t.cast.trashed}/opened`))
    await t.db.update(artifacts).set({ deletedAt: t.clock.now }).where(eq(artifacts.id, older))
    expect(await recent(`&orgId=${t.cast.orgId}`)).toEqual([t.cast.doc])
  })

  test('recent opens hide rows the user can no longer read and keep only the newest per user', async () => {
    const t = await routeFixture()
    const as = t.cast.viewer
    expect((await t.request('PUT', `/artifacts/${t.cast.doc}/opened`, undefined, as)).status).toBe(204)
    expect((await list(await t.request('GET', '/artifacts?filter=recent', undefined, as))).length).toBe(1)
    await t.db
      .update(shares)
      .set({ revokedAt: NOW })
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, as)))
    await expectHidden(await t.request('PUT', `/artifacts/${t.cast.doc}/opened`, undefined, as))
    expect(await list(await t.request('GET', '/artifacts?filter=recent', undefined, as))).toEqual([])

    const ids: string[] = []
    for (let i = 0; i < RECENT_OPENS_KEEP + 3; i++) {
      ids.push(await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner }))
    }
    for (const id of ids) {
      expect((await t.request('PUT', `/artifacts/${id}/opened`)).status).toBe(204)
      t.clock.now += 1
    }
    const rows = await t.db.select().from(recentOpens).where(eq(recentOpens.userId, t.cast.owner))
    expect(rows).toHaveLength(RECENT_OPENS_KEEP)
    expect(rows.map((row) => row.artifactId).sort()).toEqual(ids.slice(3).sort())
    const page = await list(await t.request('GET', '/artifacts?filter=recent&limit=5'))
    expect(page.map((item: { id: string }) => item.id)).toEqual(ids.slice(-5).reverse())
  })

  test('guest duplicate requires an organization they can create in, without inheriting sharing or folder', async () => {
    const t = await routeFixture()
    await t.db.update(artifacts).set({ folderId: t.folder }).where(eq(artifacts.id, t.cast.doc))
    const path = `/artifacts/${t.cast.doc}/duplicate`
    expect((await t.request('POST', path, { orgId: t.cast.orgId }, t.cast.guestViewer)).status).toBe(403)
    expect((await t.request('POST', path, {}, t.cast.guestViewer)).status).toBe(422)
    await seedMember(t.db, t.cast.otherOrgId, t.cast.guestViewer)
    const copy = await t.request('POST', path, { title: '私の写し' }, t.cast.guestViewer)
    expect(copy.status).toBe(201)
    const view = await copy.json()
    expect(view).toMatchObject({
      orgId: t.cast.otherOrgId,
      title: '私の写し',
      role: 'owner',
      sharing: 'private',
      folderId: null,
      // 直し L: 版の無い元は、複製の前に部屋が版1を前倒しで作り、その版を写す（前は null の空の写し）。
      copiedFrom: { artifactId: t.cast.doc, version: 1 },
    })
    await expectHidden(await t.request('GET', `/artifacts/${view.id}`, undefined, t.cast.owner))
  })

  test('duplicate copies only the saved current version and its attachments; purging source leaves shared bytes', async () => {
    const t = await routeFixture()
    const stored = await putContent(t.bucket as unknown as R2Bucket, new TextEncoder().encode('snapshot'))
    await seedVersion(t.db, { artifactId: t.cast.doc })
    await seedVersion(t.db, { artifactId: t.cast.doc, storageKey: stored.key, contentHash: stored.contentHash })
    const attachment = await seedAttachment(t.db, { artifactId: t.cast.doc, versionNo: 2, createdBy: t.cast.owner })
    await seedAttachment(t.db, { artifactId: t.cast.doc, versionNo: 1, createdBy: t.cast.owner })
    await t.bucket.put(contentKey(attachment.contentHash), 'photo')
    const response = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.viewer, key)
    expect(response.status).toBe(201)
    const copy = await response.json()
    expect(copy).toMatchObject({
      currentVersion: 1,
      copiedFrom: { artifactId: t.cast.doc, version: 2 },
      sharing: 'private',
    })
    expect(await t.db.select().from(versions).where(eq(versions.artifactId, copy.id))).toMatchObject([
      { versionNo: 1, storageKey: stored.key },
    ])
    // 写しの版1の行と、写しの下書きの行（T2a-7: 写しの画像が引く行）。どちらも同じ中身を指す。
    const copied = await t.db.select().from(attachments).where(eq(attachments.artifactId, copy.id))
    expect(copied.map((r) => [r.versionNo, r.contentHash]).sort()).toEqual(
      [
        [1, attachment.contentHash],
        [null, attachment.contentHash],
      ].sort(),
    )
    expect((await t.request('DELETE', `/artifacts/${t.cast.doc}`)).status).toBe(200)
    expect((await t.request('DELETE', `/trash/${t.cast.doc}`)).status).toBe(202)
    expect(await t.bucket.get(stored.key)).not.toBeNull()
    expect(await t.bucket.get(contentKey(attachment.contentHash))).not.toBeNull()
    expect(await t.db.select().from(artifacts).where(eq(artifacts.id, copy.id))).toMatchObject([
      { copiedFromArtifactId: null, copiedFromVersion: 2 },
    ])
  })

  test('fix 11: the copied version 1 keeps the title of the copy (the version title column is copied too)', async () => {
    const t = await routeFixture()
    await t.db.update(artifacts).set({ title: 'Original' }).where(eq(artifacts.id, t.cast.doc))
    await seedVersion(t.db, { artifactId: t.cast.doc, title: 'Original when saved' })
    const named = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, { title: 'My copy' }, t.cast.viewer, {
      'Idempotency-Key': 'fix-11-named',
    })
    expect(named.status).toBe(201)
    const plain = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.viewer, {
      'Idempotency-Key': 'fix-11-plain',
    })
    expect(plain.status).toBe(201)
    for (const [res, title] of [
      [named, 'My copy'],
      [plain, 'Original'],
    ] as const) {
      const { id } = (await res.json()) as { id: string }
      expect(await t.db.select().from(versions).where(eq(versions.artifactId, id))).toMatchObject([
        { versionNo: 1, title },
      ])
    }
  })

  test('a public link alone gives no list or detail access', async () => {
    const t = await routeFixture()
    await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    await expectHidden(await t.request('GET', `/artifacts/${t.cast.doc}`, undefined, t.cast.admin))
    expect(await list(await t.request('GET', '/artifacts', undefined, t.cast.admin))).toEqual([])
  })

  test('rate checks fail closed and leave no state', async () => {
    const t = await routeFixture()
    t.rate.allowed = false
    const limited = await t.request('POST', '/artifacts', { kind: 'doc' })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    t.rate.broken = true
    expect((await t.request('POST', '/artifacts', { kind: 'doc' })).status).toBe(503)
    delete (t.env as Partial<typeof t.env>).RL_WRITE
    expect((await t.request('POST', '/artifacts', { kind: 'doc' })).status).toBe(503)
    expect(await t.db.select().from(auditLog)).toEqual([])
  })

  // fix 4: 消し始めた行（deleted_at = PURGE_CLAIMED = -1）は、ごみ箱の一覧に出さず、戻せない。30日の境目が
  // 負になる時計（早い時刻）でも同じ（境目とは別に deleted_at > 0 を置く）。
  for (const [label, at] of [
    ['now', NOW],
    ['a clock whose 30-day cutoff is below zero', TRASH_RETENTION_MS / 2],
  ] as const) {
    test(`a row being purged is not listed in the trash and cannot be restored (${label})`, async () => {
      const t = await routeFixture()
      t.clock.now = at
      await t.db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(eq(artifacts.id, t.cast.trashed))
      expect(await list(await t.request('GET', '/trash'))).toEqual([])
      await expectHidden(await t.request('POST', `/artifacts/${t.cast.trashed}/restore`))
      expect((await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.trashed)))[0]?.deletedAt).toBe(
        PURGE_CLAIMED,
      )
    })
  }

  test('trashed documents cease to be restorable at exactly 30 days', async () => {
    const t = await routeFixture()
    t.clock.now += TRASH_RETENTION_MS
    expect(await list(await t.request('GET', '/trash'))).toEqual([])
    await expectHidden(await t.request('POST', `/artifacts/${t.cast.trashed}/restore`))
  })
})

describe('artifact input', () => {
  for (const [body, error] of [
    [null, 'invalid_json'],
    [[], 'invalid_json'],
    [{ kind: 'page' }, 'invalid_kind'],
    [{ kind: 'doc', title: 42 }, 'invalid_title'],
    [{ kind: 'doc', title: 'あ'.repeat(201) }, 'invalid_title'],
    [{ kind: 'doc', title: 'ab\u202e.txt' }, 'invalid_title'],
    [{ kind: 'doc', title: 'a\nb' }, 'invalid_title'],
    [{ kind: 'doc', visibility: 'public' }, 'unknown_field'],
    [{ kind: 'doc', orgId: '../bad' }, 'invalid_orgId'],
    [{ kind: 'doc', title: 'a'.repeat(17_000) }, 'body_too_large'],
  ]) {
    test(`create refuses ${error}: ${String(JSON.stringify(body)).slice(0, 36)}`, async () => {
      const t = await routeFixture()
      const response = await t.request('POST', '/artifacts', body)
      expect(response.status).toBe(error === 'body_too_large' ? 413 : 422)
      expect(await response.json()).toMatchObject({ error, message: expect.any(String), fix: expect.any(String) })
    })
  }

  for (const query of [
    'limit=0',
    'limit=101',
    'limit=1.5',
    'filter=bogus',
    'sort=bogus',
    'cursor=bogus',
    'folderId=../bad',
    'kind=bogus',
    `q=${'あ'.repeat(101)}`,
  ]) {
    test(`list refuses ${query.slice(0, 40)}`, async () => {
      const t = await routeFixture()
      expect((await t.request('GET', `/artifacts?${query}`)).status).toBe(422)
    })
  }
})

describe('a purge waits until the room has deleted its own storage (T1-4b)', () => {
  test('an undelivered purge notice leaves the row, its files and the claim for the next run', async () => {
    const t = await routeFixture()
    const stored = await putContent(t.bucket as unknown as R2Bucket, new TextEncoder().encode('room-purge-check'))
    await seedVersion(t.db, { artifactId: t.cast.doc, versionNo: 1, storageKey: stored.key })
    expect((await t.request('DELETE', `/artifacts/${t.cast.doc}`)).status).toBe(200)
    t.room.delivers = false
    expect((await t.request('DELETE', `/trash/${t.cast.doc}`)).status).toBe(202)
    expect(t.notices.at(-1)).toEqual({ id: t.cast.doc, notice: { kind: 'purged' } })
    expect(
      await t.db.select({ deletedAt: artifacts.deletedAt }).from(artifacts).where(eq(artifacts.id, t.cast.doc)),
    ).toEqual([{ deletedAt: PURGE_CLAIMED }])
    expect(await t.bucket.get(stored.key)).not.toBeNull()
    const doneRecords = async () =>
      (await t.db.select().from(auditLog).where(eq(auditLog.action, 'artifact.purge'))).filter(
        (row) => (row.detail as { stage?: string } | null)?.stage === 'done',
      )
    expect(await doneRecords()).toEqual([]) // 「依頼を受けた」の記録だけがあり、「消し終えた」は無い

    // 次の回（定期実行）で部屋が受け取れれば、R2 と D1 が消え、記録が1つ残る。
    const report = await purgeDueArtifacts(
      { db: t.db, bucket: t.bucket, notifyPurged: async () => ({ delivered: true }), now: NOW },
      SYSTEM_ACTOR,
    )
    expect(report.purged).toEqual([t.cast.doc])
    expect(await t.db.select().from(artifacts).where(eq(artifacts.id, t.cast.doc))).toEqual([])
    expect(await t.bucket.get(stored.key)).toBeNull()
    expect(await doneRecords()).toMatchObject([{ detail: { stage: 'done', roomNotified: true } }])
  })
})

test('a purge also deletes what a room repair moved aside (room-quarantine/<id>/), and nothing of other artifacts', async () => {
  const t = await routeFixture()
  const bucket = t.bucket as unknown as R2Bucket
  const mine = Array.from({ length: 3 }, (_, i) => `room-quarantine/${t.cast.doc}/1700000000000-${i}.bin`)
  const others = `room-quarantine/${t.cast.doc}x/1700000000000-0.bin` // 前置きだけが似た、別の文書
  for (const key of [...mine, others]) await bucket.put(key, new TextEncoder().encode('fragment'))
  expect((await t.request('DELETE', `/artifacts/${t.cast.doc}`)).status).toBe(200)
  expect((await t.request('DELETE', `/trash/${t.cast.doc}`)).status).toBe(202)
  for (const key of mine) expect(await t.bucket.get(key)).toBeNull()
  expect(await t.bucket.get(others)).not.toBeNull()
  const [done] = (await t.db.select().from(auditLog).where(eq(auditLog.action, 'artifact.purge'))).filter(
    (row) => (row.detail as { stage?: string } | null)?.stage === 'done',
  )
  expect(done?.detail).toMatchObject({ quarantined: 3 })
})

// fix 6: 文書を作る文は、列を名前つきで並べる（位置だけで合わせない）。表の列の名前・順と、選ぶ列の別名が同じ。
describe('insertArtifactStatement names its columns (fix 6)', () => {
  test('every inserted column comes from a source column with the same name, in the same order', async () => {
    const t = await routeFixture()
    const q = insertArtifactStatement(t.db, {
      id: 'named-1',
      orgId: t.cast.orgId,
      ownerId: t.cast.owner,
      kind: 'doc',
      title: 'T',
      folderId: null,
      createdAt: NOW,
      updatedAt: NOW,
      limits: NO_ORG_LIMITS,
    }).toSQL().sql
    const target = /insert into "artifacts" \(([^)]*)\)/i
      .exec(q)?.[1]
      ?.split(',')
      .map((c) => c.trim().replaceAll('"', ''))
    const aliases = [...q.matchAll(/ as "([a-z0-9_]+)"/g)].map((m) => m[1])
    expect(target).toEqual(Object.values(getTableColumns(artifacts)).map((c) => c.name))
    expect(aliases).toEqual(target)
    // そして、値が正しい列に入る。
    await batchAll(t.db, [
      insertArtifactStatement(
        t.db,
        {
          id: 'named-2',
          orgId: t.cast.orgId,
          ownerId: t.cast.owner,
          kind: 'board',
          title: 'B',
          folderId: t.folder,
          createdAt: NOW,
          updatedAt: NOW + 1,
          limits: NO_ORG_LIMITS,
        },
        { fromId: t.cast.doc, version: 2, allowed: sql`1 = 1` },
      ),
    ] as const)
    expect((await t.db.select().from(artifacts).where(eq(artifacts.id, 'named-2')))[0]).toMatchObject({
      orgId: t.cast.orgId,
      ownerId: t.cast.owner,
      kind: 'board',
      title: 'B',
      folderId: t.folder,
      metaRev: 0,
      currentVersion: 1,
      copiedFromArtifactId: t.cast.doc,
      copiedFromVersion: 2,
      createdAt: NOW,
      updatedAt: NOW + 1,
      deletedAt: null,
      deletedBy: null,
    })
  })

  test('TC-1: the old kind column gets the same kind, and "page" for sheet and slides (the new column is the one we read)', async () => {
    const t = await routeFixture()
    const kinds = ['doc', 'board', 'sheet', 'slides'] as const
    await batchAll(
      t.db,
      kinds.map((kind) =>
        insertArtifactStatement(t.db, {
          id: `kind-${kind}`,
          orgId: t.cast.orgId,
          ownerId: t.cast.owner,
          kind,
          title: kind,
          folderId: null,
          createdAt: NOW,
          updatedAt: NOW,
          limits: NO_ORG_LIMITS,
        }),
      ) as never,
    )
    const rows = await t.db
      .select({ id: artifacts.id, kind: artifacts.kind, legacy: artifacts.kindLegacy })
      .from(artifacts)
      .where(sql`${artifacts.id} LIKE 'kind-%'`)
      .orderBy(artifacts.id)
    expect(rows).toEqual([
      { id: 'kind-board', kind: 'board', legacy: 'board' },
      { id: 'kind-doc', kind: 'doc', legacy: 'doc' },
      { id: 'kind-sheet', kind: 'sheet', legacy: 'page' },
      { id: 'kind-slides', kind: 'slides', legacy: 'page' },
    ])
  })
})

describe('TC-1: the create endpoint makes only doc and board (sheet and slides are not creatable yet)', () => {
  for (const kind of ['sheet', 'slides', 'page']) {
    test(`"${kind}" is refused with 422 invalid_kind, and no row is made`, async () => {
      const t = await routeFixture()
      const before = (await t.db.select({ id: artifacts.id }).from(artifacts)).length
      const res = await t.request('POST', '/artifacts', { kind, title: 'x' }, t.cast.owner)
      expect(res.status).toBe(422)
      expect(await res.json()).toMatchObject({ error: 'invalid_kind' })
      expect((await t.db.select({ id: artifacts.id }).from(artifacts)).length).toBe(before)
    })
  }

  test('the list accepts the new kinds as a filter (and finds a sheet row by its new column)', async () => {
    const t = await routeFixture()
    await seedArtifact(t.db, { id: 'sheet-1', orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'sheet', title: 'S' })
    const res = await t.request('GET', '/artifacts?kind=sheet', undefined, t.cast.owner)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.items.map((i: { id: string; kind: string }) => [i.id, i.kind])).toEqual([['sheet-1', 'sheet']])
    expect((await t.request('GET', '/artifacts?kind=nope', undefined, t.cast.owner)).status).toBe(422)
  })
})

describe('fix L: a copy holds the content the source shows now (SPEC v04 10.2a-1)', () => {
  const versionsOf = (t: Awaited<ReturnType<typeof routeFixture>>, id: string) =>
    t.db.select().from(versions).where(eq(versions.artifactId, id))

  test('① a source with no version yet: the copy has content (version 1 made early as auto, nobody named)', async () => {
    const t = await routeFixture()
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.viewer)
    expect(res.status).toBe(201)
    const copy = await res.json()
    expect(copy).toMatchObject({ currentVersion: 1, copiedFrom: { artifactId: t.cast.doc, version: 1 } })
    const source = await versionsOf(t, t.cast.doc)
    expect(source).toHaveLength(1)
    expect(source[0]).toMatchObject({ trigger: 'auto', actorVia: 'system', actorUserId: null })
    expect(await versionsOf(t, copy.id)).toHaveLength(1)
    expect(t.snapshot.requests).toEqual([{ id: t.cast.doc, request: expect.objectContaining({ onlyIfChanged: true }) }])
  })

  test('② a viewer copying an unchanged source three times adds no version to the source', async () => {
    const t = await routeFixture()
    await seedVersion(t.db, { artifactId: t.cast.doc })
    for (let i = 0; i < 3; i++) {
      const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.viewer)
      expect(res.status).toBe(201)
      expect(await res.json()).toMatchObject({ copiedFrom: { version: 1 } })
    }
    expect(await versionsOf(t, t.cast.doc)).toHaveLength(1)
  })

  test('③⑤ a viewer copying a changed source adds exactly one automatic version, without the viewer’s name, and copies it', async () => {
    const t = await routeFixture()
    await seedVersion(t.db, { artifactId: t.cast.doc })
    t.snapshot.changed.add(t.cast.doc)
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.viewer)
    expect(await res.json()).toMatchObject({ copiedFrom: { version: 2 } })
    const source = await versionsOf(t, t.cast.doc)
    expect(source.map((v) => v.versionNo)).toEqual([1, 2])
    expect(source[1]).toMatchObject({ trigger: 'auto', actorVia: 'system', actorUserId: null })
    expect(source.some((v) => v.actorUserId === t.cast.viewer)).toBe(false)
  })

  test('unchanged, but an automatic version landed meanwhile: the copy takes the newest version (read again)', async () => {
    const t = await routeFixture()
    await seedVersion(t.db, { artifactId: t.cast.doc })
    t.snapshot.raced.add(t.cast.doc)
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.viewer)
    expect(await res.json()).toMatchObject({ copiedFrom: { version: 2 } })
  })

  test('④ when the room cannot save, nothing is copied: 503, no new artifact row, no source version, no audit', async () => {
    const t = await routeFixture()
    const before = (await t.db.select().from(artifacts)).length
    const auditBefore = (await t.db.select().from(auditLog)).length
    for (const fail of [
      { ok: false, reason: 'unreachable' } as const,
      { ok: false, reason: 'storage_failed', detail: 'apply_frozen' } as const,
      { ok: false, reason: 'storage_failed', detail: 'write_frozen' } as const,
    ]) {
      t.snapshot.fail = fail
      const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.owner)
      expect(res.status).toBe(503)
    }
    t.snapshot.fail = { ok: false, reason: 'bad_request', detail: 'artifact_gone' }
    expect((await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.owner)).status).toBe(404)
    expect((await t.db.select().from(artifacts)).length).toBe(before)
    expect(await versionsOf(t, t.cast.doc)).toHaveLength(0)
    expect((await t.db.select().from(auditLog)).length).toBe(auditBefore)
  })

  test('the room is not asked when the person may not copy (no version is made for a refused request)', async () => {
    const t = await routeFixture()
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, t.cast.outsider)
    expect(res.status).toBe(404)
    expect(t.snapshot.requests).toEqual([])
  })
})
