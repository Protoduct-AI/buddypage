import { describe, expect, test } from 'bun:test'
import { ARTIFACT_ACTIONS, type ArtifactAction, ARTIFACT_ACTION_RULES } from '@app/shared'
import { type SQL, and, eq, like, sql } from 'drizzle-orm'
import { artifacts, folders, orgMembers, orgs } from '../db/schema'
import {
  seedApiKey,
  seedArtifact,
  seedCast,
  seedFolder,
  seedMember,
  seedOAuthGrant,
  seedOrg,
  seedProject,
  seedProjectMember,
  seedShare,
  seedUser,
  seedVersion,
} from '../db/seed'
import { type HarnessDb, makeDb } from '../test/harness'
import { type Principal, authorizeMany, ownedTrashWhere, visibleArtifacts } from './index'

// 一覧は「権限のあるものだけ」を、1つの問い合わせで引く（1件ずつ判定しない）。
// そのための SQL の条件（visibleArtifacts）は、権限の判定（./access.ts）と同じ決まりを、別の言葉で書いたもの。
// 2つがずれると、一覧に出るのに開けない・開けるのに一覧に出ない、が起きる。
// だから、でたらめに作った場面で、2つの答えが同じになることを見張る。

const NOW = 1_800_000_000_000
const session = (userId: string): Principal => ({ via: 'session', userId })

/** 種から決まる、でたらめな数（テストを、毎回同じ場面で回すため）。 */
function rng(seed: number) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

async function listed(db: HarnessDb, principal: Principal, action: ArtifactAction = 'artifact.read') {
  const visible = visibleArtifacts(principal, NOW, action)
  const rows = await db
    .select({ id: artifacts.id, role: visible.role.as('role') })
    .from(artifacts)
    .where(visible.where)
  return new Map(rows.map((r) => [r.id, r.role]))
}

/**
 * でたらめなフォルダの木（深さ 8 まで）とプロジェクトを作り、文書の一部をフォルダへ入れる。
 * プロジェクトは、行なし・共有前・停止中・共有中を混ぜる。組織の全員の役割・メンバー（外された人・ゲスト・知らない役割の言葉）も混ぜる。
 * 返すもの: 生きている（共有中で止まっていない、同じ組織の）プロジェクトに入った文書の数（`inLive`）、
 * `project_id` を別の組織のいちばん上のフォルダに向けたフォルダ（`crossFolders`）、そのうち生きているプロジェクトを
 * 指すフォルダに入った、同じ組織の文書の数（`crossLive`）。
 */
async function placeInProjects(
  db: HarnessDb,
  raw: (statement: SQL) => Promise<void>,
  random: () => number,
  orgIds: readonly string[],
  userIds: readonly string[],
  artifactIds: readonly string[],
): Promise<{ inLive: number; crossFolders: string[]; crossLive: number }> {
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]
  const chance = (p: number) => random() < p
  const folderInfo = new Map<string, { orgId: string; projectId: string | null }>()
  const liveProjects = new Set<string>()
  const tops: { id: string; orgId: string }[] = []
  for (const orgId of orgIds) {
    for (let t = 0; t < 3; t++) {
      const createdBy = pick(userIds)
      const top = await seedFolder(db, { orgId, createdBy })
      folderInfo.set(top, { orgId, projectId: top })
      tops.push({ id: top, orgId })
      const depth = new Map([[top, 0]])
      let last = top
      for (let i = 0; i < 8; i++) {
        const parentId = chance(0.6) ? last : pick([...depth.keys()])
        if ((depth.get(parentId) ?? 0) >= 8) continue
        last = await seedFolder(db, { orgId, createdBy, parentId })
        depth.set(last, (depth.get(parentId) ?? 0) + 1)
        folderInfo.set(last, { orgId, projectId: top })
      }
      // プロジェクトの行: 無い（整理だけ）・共有前・停止中・共有中。
      const state = pick(['none', 'unshared', 'paused', 'live', 'live', 'live'] as const)
      if (state !== 'none') {
        await seedProject(db, {
          folderId: top,
          sharedAt: state === 'unshared' ? null : NOW - 100,
          sharedBy: state === 'unshared' ? null : createdBy,
          pausedAt: state === 'paused' ? NOW - 10 : null,
          orgRole: pick([null, null, 'viewer', 'commenter', 'editor'] as const),
        })
        // 表の CHECK が入れさせない、組織の全員の役割の言葉。
        if (chance(0.1))
          await raw(sql`UPDATE projects SET org_role = ${pick(['manager', 'owner', ''])} WHERE folder_id = ${top}`)
        for (const userId of userIds) {
          if (!chance(0.45)) continue
          await seedProjectMember(db, {
            projectId: top,
            userId,
            role: pick(['viewer', 'commenter', 'editor', 'manager'] as const),
            addedBy: createdBy,
            removedAt: chance(0.2) ? NOW - 1 : null,
          })
          if (chance(0.06))
            await raw(
              sql`UPDATE project_members SET role = ${pick(['owner', 'admin', ''])} WHERE project_id = ${top} AND user_id = ${userId}`,
            )
        }
      }
      if (state === 'live') liveProjects.add(top)
    }
  }
  // 壊れた・古い行: 先祖の写しが無い（整理だけのフォルダとして扱う）、別の組織のプロジェクト（いちばん上の
  // フォルダ）を指す。後者は、指す先が生きていても役割にならない（判定も一覧の SQL も、いちばん上のフォルダの組織を見る）。
  const folderIds = [...folderInfo.keys()]
  const crossFolders: string[] = []
  for (const id of folderIds) {
    const info = folderInfo.get(id) as { orgId: string; projectId: string | null }
    if (chance(0.08)) {
      await db.update(folders).set({ projectId: null }).where(eq(folders.id, id))
      info.projectId = null
    } else if (chance(0.1)) {
      const other = (pick(tops.filter((t) => t.orgId !== info.orgId)) as { id: string }).id
      await db.update(folders).set({ projectId: other }).where(eq(folders.id, id))
      info.projectId = other
      crossFolders.push(id)
    }
  }
  let inLive = 0
  let crossLive = 0
  for (const artifactId of artifactIds) {
    if (!chance(0.75)) continue
    const row = await db.select({ orgId: artifacts.orgId }).from(artifacts).where(eq(artifacts.id, artifactId)).get()
    // ほとんどは同じ組織のフォルダ。たまに、別の組織のフォルダ（口は作らないが、判定は役割にしない）。
    const sameOrg = folderIds.filter((f) => folderInfo.get(f)?.orgId === row?.orgId)
    const folderId = chance(0.92) ? pick(sameOrg) : pick(folderIds)
    await db.update(artifacts).set({ folderId }).where(eq(artifacts.id, artifactId))
    const info = folderInfo.get(folderId)
    if (info?.orgId === row?.orgId && info?.projectId && liveProjects.has(info.projectId)) {
      if (crossFolders.includes(folderId)) crossLive++
      else inLive++
    }
  }
  return { inLive, crossFolders, crossLive }
}

describe('visibleArtifacts — the list filter agrees with the decision, cell by cell', () => {
  test('a list is one statement, outside any batch', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    db.resetCounters()
    const rows = await listed(db, session(cast.viewer))
    expect(db.counters).toMatchObject({ batches: 0, loose: 1 })
    expect([...rows]).toEqual([[cast.doc, 'viewer']])
  })

  test('the cast: each person lists exactly what they may read, with their role', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const expected: Record<string, [string, string][]> = {
      owner: [[cast.doc, 'owner']],
      editor: [[cast.doc, 'editor']],
      commenter: [[cast.doc, 'commenter']],
      viewer: [[cast.doc, 'viewer']],
      // 管理者・組織の owner・ただのメンバー・ほかの組織の人・外された人・無効な人には、何も出ない。
      admin: [],
      orgOwner: [],
      member: [],
      outsider: [],
      removed: [],
      inactive: [],
      // ゲストは、その人あての共有だけ。共有の無いゲストには、何も出ない。
      guestEditor: [[cast.doc, 'editor']],
      guestCommenter: [[cast.doc, 'commenter']],
      guestViewer: [[cast.doc, 'viewer']],
      guestNoShare: [],
    }
    const check = async (want: Record<string, [string, string][]>) => {
      for (const [who, rows] of Object.entries(want)) {
        const got = [...(await listed(db, session(cast[who as keyof typeof want] as string)))]
        expect([who, got.sort()]).toEqual([who, [...rows].sort()])
      }
    }
    await check(expected)

    // 「組織の全員」あての共有は、メンバーには出て、ゲストには出ない（ゲストの持ち物も出ない）。
    const orgWide = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.admin })
    await seedShare(db, { artifactId: orgWide, orgId: cast.orgId, role: 'commenter', createdBy: cast.admin })
    await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.guestNoShare })
    await check({
      member: [[orgWide, 'commenter']],
      viewer: [
        [cast.doc, 'viewer'],
        [orgWide, 'commenter'],
      ],
      guestViewer: [[cast.doc, 'viewer']],
      guestNoShare: [],
    })

    // 組織が外部共有を止めると、ゲストの一覧は空になる。メンバーは変わらない。戻すと再開する。
    await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))
    await check({
      guestEditor: [],
      guestCommenter: [],
      guestViewer: [],
      guestNoShare: [],
      editor: [
        [cast.doc, 'editor'],
        [orgWide, 'commenter'],
      ],
    })
    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    await check({ guestEditor: [[cast.doc, 'editor']] })
  })

  test('the trash list is the owner’s own trashed artifacts, and nobody else’s', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const trash = async (userId: string) =>
      (
        await db
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(ownedTrashWhere(session(userId), NOW))
      ).map((r) => r.id)
    expect(await trash(cast.owner)).toEqual([cast.trashed])
    for (const who of [cast.editor, cast.admin, cast.orgOwner, cast.removed, cast.inactive])
      expect(await trash(who)).toEqual([])
    // 持ち主でも、組織から外された人・無効にされた人には、ごみ箱も出ない。
    const gone = await seedUser(db)
    await seedMember(db, cast.orgId, gone, 'member', { removedAt: NOW - 1 })
    await seedArtifact(db, { orgId: cast.orgId, ownerId: gone, deletedAt: NOW - 1 })
    await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.inactive, deletedAt: NOW - 1 })
    expect(await trash(gone)).toEqual([])
    expect(await trash(cast.inactive)).toEqual([])
    // ゲストは、持ち主にならない。ゲストが持ち主の行があっても（メンバーだったときに作った）、ごみ箱に出ない。
    await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.guestEditor, deletedAt: NOW - 1 })
    expect(await trash(cast.guestEditor)).toEqual([])
    // エージェント（OAuth）は、ごみ箱を扱えない。API キーは、削除の範囲があって、生きているときだけ。
    const liveKey = await seedApiKey(db, { userId: cast.owner, scopes: ['artifacts:delete'], createdAt: NOW - 1000 })
    const deadKey = await seedApiKey(db, {
      userId: cast.owner,
      scopes: ['artifacts:delete'],
      createdAt: NOW - 1000,
      revokedAt: NOW - 1,
    })
    const noScope = await seedApiKey(db, { userId: cast.owner, scopes: ['artifacts:read'], createdAt: NOW - 1000 })
    const trashVia = async (credentialId: string, scopes: readonly string[]) =>
      (
        await db
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(ownedTrashWhere({ via: 'api_key', userId: cast.owner, credentialId, scopes } as Principal, NOW))
      ).map((r) => r.id)
    expect(await trashVia(liveKey, ['artifacts:delete'])).toEqual([cast.trashed])
    expect(await trashVia(deadKey, ['artifacts:delete'])).toEqual([])
    expect(await trashVia(noScope, ['artifacts:delete'])).toEqual([])
    expect(await trashVia(liveKey, ['artifacts:read'])).toEqual([])
    const grant = await seedOAuthGrant(db, { userId: cast.owner, createdAt: NOW - 1000 })
    const agent: Principal = {
      via: 'oauth',
      userId: cast.owner,
      credentialId: grant,
      clientId: 'client-1',
      scopes: ['artifacts:read'],
    }
    expect(await db.select({ id: artifacts.id }).from(artifacts).where(ownedTrashWhere(agent, NOW))).toEqual([])
  })

  test('a membership word the code does not know gives nothing — in the list and in the decision', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    // 表の CHECK は、知らない言葉を入れさせない。CHECK を広げたのに、判定を直し忘れた、という場面を作る。
    await db.run(sql`PRAGMA ignore_check_constraints = ON`)
    await db
      .update(orgMembers)
      .set({ role: 'superadmin' as never })
      .where(eq(orgMembers.userId, cast.editor))
    await db
      .update(orgMembers)
      .set({ role: 'superadmin' as never })
      .where(eq(orgMembers.userId, cast.owner))
    await db.run(sql`PRAGMA ignore_check_constraints = OFF`)
    for (const userId of [cast.editor, cast.owner]) {
      expect([...(await listed(db, session(userId)))]).toEqual([])
      const decided = await authorizeMany(db, session(userId), [cast.doc], 'artifact.read', NOW)
      expect(decided.get(cast.doc)).toMatchObject({ ok: false, status: 404, detail: 'not_member' })
    }
    expect([...(await listed(db, session(cast.viewer)))]).toEqual([[cast.doc, 'viewer']])
  })

  test('the filter composes with the caller’s own conditions (search, folder, kind)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const second = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, title: 'quarterly plan' })
    const hidden = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.admin, title: 'quarterly secret' })
    await seedShare(db, { artifactId: second, userId: cast.viewer, role: 'commenter', createdBy: cast.owner })
    const visible = visibleArtifacts(session(cast.viewer), NOW)
    const rows = await db
      .select({ id: artifacts.id, role: visible.role.as('role') })
      .from(artifacts)
      .where(and(visible.where, like(artifacts.title, '%quarterly%')))
    expect(rows).toEqual([{ id: second, role: 'commenter' }])
    expect(rows.map((r) => r.id)).not.toContain(hidden)
  })

  test('random worlds: for every person and every readable action, the listed set equals the decided set', async () => {
    const random = rng(20261124)
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]
    const chance = (p: number) => random() < p
    let compared = 0
    let visibleCells = 0
    let brokenRows = 0
    let projectCells = 0
    let crossLiveCells = 0

    for (let round = 0; round < 12; round++) {
      const db = makeDb()
      // 表の CHECK が入れさせない値（並びでない scopes、知らない役割の言葉）も入れて、判定と SQL を比べる。
      const raw = async (statement: Parameters<typeof db.run>[0]) => {
        await db.run(sql`PRAGMA ignore_check_constraints = ON`)
        await db.run(statement)
        await db.run(sql`PRAGMA ignore_check_constraints = OFF`)
      }
      const orgIds = [await seedOrg(db), await seedOrg(db)]
      // 組織ごとに、外部共有のオンオフを混ぜる（オフの間は、ゲストが止まる）。
      for (const org of orgIds) {
        if (chance(0.4)) await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, org))
        // 管理者の設定のエージェント（TC-3）。切る（0）と、読めない値（2）も混ぜる。どちらも、鍵と MCP は届かない。
        if (chance(0.4)) await db.run(sql`UPDATE "orgs" SET "agents_enabled" = ${pick([0, 2])} WHERE "id" = ${org}`)
      }
      const userIds: string[] = []
      for (let i = 0; i < 8; i++) {
        const user = await seedUser(db, { isActive: !chance(0.15) })
        userIds.push(user)
        for (const org of orgIds) {
          if (chance(0.7)) {
            await seedMember(
              db,
              org,
              user,
              pick(['member', 'member', 'admin', 'owner', 'guest', 'guest', 'guest'] as const),
              {
                removedAt: chance(0.15) ? NOW - 1 : null,
              },
            )
          }
        }
      }
      const artifactIds: string[] = []
      for (let i = 0; i < 14; i++) {
        const org = pick(orgIds)
        const owner = pick(userIds)
        const id = await seedArtifact(db, { orgId: org, ownerId: owner, deletedAt: chance(0.2) ? NOW - 1 : null })
        artifactIds.push(id)
        // 版がある文書では、固定の版の共有（役割として数えない）も混ぜる。
        const hasVersion = chance(0.4)
        if (hasVersion) await seedVersion(db, { artifactId: id })
        const taken = new Set<string>()
        for (let s = 0; s < 4; s++) {
          const toOrg = chance(0.25)
          const subject = toOrg ? pick(orgIds) : pick(userIds)
          const revokedAt = chance(0.2) ? NOW - 1 : null
          // 生きている共有は、同じ相手に1つ（表の決まり）。
          if (revokedAt === null && taken.has(subject)) continue
          if (revokedAt === null) taken.add(subject)
          const shareId = await seedShare(db, {
            artifactId: id,
            ...(toOrg ? { orgId: subject } : { userId: subject }),
            role: pick(['viewer', 'commenter', 'editor'] as const),
            expiresAt: pick([null, null, NOW + 1000, NOW, NOW - 1000]),
            pinnedVersion: hasVersion && chance(0.25) ? 1 : null,
            revokedAt,
            createdBy: owner,
          })
          // 役割にならない共有も混ぜる: 先の段の相手の種類（group・email）、知らない役割の言葉。
          if (chance(0.1))
            await raw(sql`UPDATE shares SET subject_type = ${pick(['group', 'email'])} WHERE id = ${shareId}`)
          if (chance(0.08))
            await raw(sql`UPDATE shares SET role = ${pick(['owner', 'admin', ''])} WHERE id = ${shareId}`)
          // 期限が、数でない（判定は、切れたものとして扱う）。
          if (chance(0.08))
            await raw(sql`UPDATE shares SET expires_at = ${pick(['never', '', '2999-01-01'])} WHERE id = ${shareId}`)
        }
      }
      // プロジェクト（一番上のフォルダ）。上の場面の作り方を変えないよう、別の種で作り、文書をあとからフォルダへ入れる。
      const placed = await placeInProjects(db, raw, rng(7_000 + round), orgIds, userIds, artifactIds)
      projectCells += placed.inLive
      crossLiveCells += placed.crossLive
      // 人ごとに、3つの道（セッション、API キー、OAuth）で比べる。鍵・許可も、生きているもの・止まったものを混ぜる。
      for (const userId of userIds) {
        const keyScopes = chance(0.7)
          ? (['artifacts:read', 'artifacts:write'] as const)
          : (['artifacts:write'] as const)
        const key = await seedApiKey(db, {
          userId,
          scopes: keyScopes,
          createdAt: NOW - 5000,
          expiresAt: chance(0.2) ? NOW - 1 : NOW + 5000,
          revokedAt: chance(0.2) ? NOW - 1 : null,
        })
        const grant = await seedOAuthGrant(db, {
          userId,
          createdAt: NOW - 5000,
          orgId: pick([null, null, ...orgIds]),
          expiresAt: chance(0.2) ? NOW - 1 : NOW + 5000,
          revokedAt: chance(0.2) ? NOW - 1 : null,
        })
        // 壊れた行も混ぜる（コードレビュー1回目の R1）。判定は、読めない欄が1つでもある行を、行ごと通さない。
        // 一覧の SQL も、同じ行を通さないこと。
        for (const [table, credentialId, otherRoute] of [
          ['api_keys', key, 'offline_access'],
          ['oauth_grants', grant, 'artifacts:delete'],
        ] as const) {
          if (chance(0.35)) {
            const broken = pick([
              '["artifacts:read","artifacts:admin"]', // 知らない言葉
              `["artifacts:read","${otherRoute}"]`, // その道では持てない言葉
              '["artifacts:read",1]', // 文字でない要素
              '["artifacts:read",null]',
              '["artifacts:read",["artifacts:write"]]',
              '{"artifacts:read":true}', // 並びでない値
              '"artifacts:read"',
              'artifacts:read', // JSON でない
              '',
            ])
            await raw(sql`UPDATE ${sql.raw(table)} SET scopes = ${broken} WHERE id = ${credentialId}`)
            brokenRows++
          }
          // 期限が、数でない。
          if (chance(0.08)) {
            await raw(
              sql`UPDATE ${sql.raw(table)} SET expires_at = ${pick(['never', '', '2999-01-01'])} WHERE id = ${credentialId}`,
            )
            brokenRows++
          }
        }
        const principals: Principal[] = [
          session(userId),
          { via: 'api_key', userId, credentialId: key, scopes: ['artifacts:read', 'artifacts:write'] },
          { via: 'oauth', userId, credentialId: grant, clientId: 'client-1', scopes: ['artifacts:read'] },
          // 許可を、別のクライアントが出してきた。
          { via: 'oauth', userId, credentialId: grant, clientId: 'another-client', scopes: ['artifacts:read'] },
          // 別の人の鍵を出してきた。
          { via: 'api_key', userId: pick(userIds), credentialId: key, scopes: ['artifacts:read'] },
        ]
        for (const principal of principals) {
          for (const action of ['artifact.read', 'comment.read', 'events.read', 'share.view'] as const) {
            const decided = await authorizeMany(db, principal, artifactIds, action, NOW)
            const allowed = new Map([...decided].flatMap(([id, d]) => (d.ok ? [[id, d.role] as const] : [])))
            const inList = await listed(db, principal, action)
            expect([principal.via, action, [...inList].sort()]).toEqual([principal.via, action, [...allowed].sort()])
            if ('clientId' in principal && principal.clientId === 'another-client') expect(inList.size).toBe(0)
            compared += artifactIds.length
            visibleCells += inList.size
          }
        }
      }
      // 別の組織のプロジェクトを指す `project_id` は、空と同じ（役割を渡さない）。空にしても、だれの一覧も変わらない。
      if (placed.crossFolders.length > 0) {
        const before = await Promise.all(userIds.map((u) => listed(db, session(u))))
        for (const id of placed.crossFolders)
          await db.update(folders).set({ projectId: null }).where(eq(folders.id, id))
        const after = await Promise.all(userIds.map((u) => listed(db, session(u))))
        expect(before.map((m) => [...m].sort())).toEqual(after.map((m) => [...m].sort()))
      }
    }
    // 比べたマスが十分あり、「見える」も「見えない」も、どちらも実際に出ていること。
    expect(compared).toBeGreaterThan(10_000)
    expect(visibleCells).toBeGreaterThan(300)
    expect(visibleCells).toBeLessThan(compared / 2)
    expect(brokenRows).toBeGreaterThan(30)
    // 生きている（共有中・止まっていない）プロジェクトの中の文書が、十分あること。
    expect(projectCells).toBeGreaterThan(20)
    // 別の組織の、生きているプロジェクトを指すフォルダに入った文書も、実際に出ていること。
    expect(crossLiveCells).toBeGreaterThan(3)
  }, 60_000) // 正しさだけを見る（12 の場面で1万マス以上を比べる。速さは見ない）。重い機械では Bun の既定の 5 秒を越えるため、上限を明示する

  // コードレビュー1回目の R1（レビューが手元で再現した食い違い）: 一覧の SQL が「要る言葉がある」ことしか
  // 見ておらず、知らない言葉が混ざった鍵で、1件ずつの判定は 401 なのに、一覧には出ていた。
  test('a key or a grant whose stored row cannot be trusted lists nothing — exactly like the decision', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const raw = async (statement: Parameters<typeof db.run>[0]) => {
      await db.run(sql`PRAGMA ignore_check_constraints = ON`)
      await db.run(statement)
      await db.run(sql`PRAGMA ignore_check_constraints = OFF`)
    }
    const key = await seedApiKey(db, { userId: cast.owner, createdAt: NOW - 1000 })
    const grant = await seedOAuthGrant(db, { userId: cast.owner, createdAt: NOW - 1000 })
    const viaKey: Principal = { via: 'api_key', userId: cast.owner, credentialId: key, scopes: ['artifacts:read'] }
    const viaGrant: Principal = {
      via: 'oauth',
      userId: cast.owner,
      credentialId: grant,
      clientId: 'client-1',
      scopes: ['artifacts:read'],
    }
    const both = async () => {
      const out: Record<string, unknown> = {}
      for (const [name, principal] of [
        ['key', viaKey],
        ['grant', viaGrant],
      ] as const) {
        const decided = await authorizeMany(db, principal, [cast.doc], 'artifact.read', NOW)
        const decision = decided.get(cast.doc)
        out[name] = {
          decided: decision?.ok ? 'ok' : decision?.outcome === 'deny' ? decision.detail : decision?.outcome,
          listed: (await listed(db, principal)).size,
          trash: (await db.select({ id: artifacts.id }).from(artifacts).where(ownedTrashWhere(principal, NOW))).length,
        }
      }
      return out
    }
    const good = { decided: 'ok', listed: 1, trash: 0 }
    const unreadable = { decided: 'credential_unreadable', listed: 0, trash: 0 }
    expect(await both()).toEqual({ key: good, grant: good })

    for (const [label, keyScopes, grantScopes] of [
      [
        'an unknown word next to the needed one',
        '["artifacts:read","artifacts:admin"]',
        '["artifacts:read","artifacts:admin"]',
      ],
      ['a word of the other route', '["artifacts:read","offline_access"]', '["artifacts:read","artifacts:delete"]'],
      ['an element that is not text', '["artifacts:read",1]', '["artifacts:read",null]'],
      ['a nested list', '["artifacts:read",["artifacts:write"]]', '[["artifacts:read"]]'],
      ['not a list', '{"artifacts:read":true}', '"artifacts:read"'],
      ['not JSON', 'artifacts:read', ''],
    ] as const) {
      await raw(sql`UPDATE api_keys SET scopes = ${keyScopes} WHERE id = ${key}`)
      await raw(sql`UPDATE oauth_grants SET scopes = ${grantScopes} WHERE id = ${grant}`)
      expect([label, await both()]).toEqual([label, { key: unreadable, grant: unreadable }])
    }
    // 直すと、また通る（壊れた行だけが止まっていた）。
    await raw(
      sql`UPDATE api_keys SET scopes = '["artifacts:read","artifacts:write","artifacts:delete"]' WHERE id = ${key}`,
    )
    await raw(sql`UPDATE oauth_grants SET scopes = '["artifacts:read","offline_access"]' WHERE id = ${grant}`)
    expect(await both()).toEqual({ key: good, grant: good })

    // 期限が数でない行も、判定と同じく通さない（SQLite は、文字を、どの数よりも大きいと比べる）。
    await raw(sql`UPDATE api_keys SET expires_at = 'never' WHERE id = ${key}`)
    await raw(sql`UPDATE oauth_grants SET expires_at = '2999-01-01' WHERE id = ${grant}`)
    expect(await both()).toEqual({ key: unreadable, grant: unreadable })
  })

  test('the trash list refuses the same broken keys', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const key = await seedApiKey(db, { userId: cast.owner, scopes: ['artifacts:delete'], createdAt: NOW - 1000 })
    const viaKey: Principal = { via: 'api_key', userId: cast.owner, credentialId: key, scopes: ['artifacts:delete'] }
    const trash = async () =>
      (await db.select({ id: artifacts.id }).from(artifacts).where(ownedTrashWhere(viaKey, NOW))).map((r) => r.id)
    expect(await trash()).toEqual([cast.trashed])
    await db.run(sql`UPDATE api_keys SET scopes = '["artifacts:delete","everything"]' WHERE id = ${key}`)
    expect(await trash()).toEqual([])
    expect((await authorizeMany(db, viaKey, [cast.trashed], 'artifact.restore', NOW)).get(cast.trashed)).toMatchObject({
      ok: false,
      status: 401,
      detail: 'credential_unreadable',
    })
  })

  test('the filter is only for actions a role decides without an approval; anything else lists nothing', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const key = await seedApiKey(db, {
      userId: cast.owner,
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
      createdAt: NOW - 1000,
    })
    const viaKey: Principal = {
      via: 'api_key',
      userId: cast.owner,
      credentialId: key,
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
    }
    for (const action of ARTIFACT_ACTIONS) {
      const rule = ARTIFACT_ACTION_RULES[action]
      const usable = rule.minRole !== null && !rule.trashed && rule.apiKey === 'allow'
      const rows = await listed(db, viaKey, action)
      if (!usable) expect([action, rows.size]).toEqual([action, 0])
    }
    expect((await listed(db, session(cast.owner), 'admin.room_repair')).size).toBe(0)
  })
})
