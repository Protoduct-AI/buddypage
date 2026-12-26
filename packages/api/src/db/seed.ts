// テスト用の種まき（表に、決まりを守った行を入れる）。**テストだけが読み込む。本体の入口からは読み込まない**
// （配布する束に、見本のデータを入れない。SPEC 8.4）。
//
// 元にしたもの: Glance の packages/api/src/test/harness.ts の seedUser などの書き方（MIT。NOTICE の 1.1）。
// 表が変わったので、新しい表に合わせて書き直した。土台（makeDb など）は src/test/harness.ts。
//
// 使い方:
//   const db = makeDb()
//   const owner = await seedUser(db)
//   const org = await seedOrg(db)
//   await seedMember(db, org, owner, 'owner')
//   const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
//   await seedShare(db, { artifactId: doc, userId: other, role: 'viewer', createdBy: owner })
//
// ID は、渡せばその値、渡さなければ連番（`u-1`、`org-2`…）。型の検査の対象なので、表を変えると、ここが先に落ちる。

import { eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ApiKeyScope, OAuthScope, OrgRole, ShareRole } from '@app/shared'
import { sha256Hex } from './hash'
import {
  type NewApiKeyRow,
  type NewArtifact,
  type NewAttachment,
  type NewComment,
  type NewCommentThread,
  type NewFolder,
  type NewOAuthGrantRow,
  type NewOrg,
  type NewProjectMemberRow,
  type NewProjectRow,
  type NewShare,
  type NewUser,
  type NewVersion,
  apiKeys,
  artifacts,
  attachments,
  commentThreads,
  comments,
  folders,
  oauthGrants,
  orgMembers,
  orgs,
  legacyKind,
  projectMembers,
  projects,
  shares,
  users,
  versions,
} from './schema'

let seq = 0
/** 重ならない ID を作る。 */
export const nextId = (prefix: string) => `${prefix}-${++seq}`

const DAY = 24 * 60 * 60 * 1000
/** 64字の16進（ハッシュの列に入れる、見本の値）。 */
export const fakeHash = (seed: string) => sha256Hex(`seed:${seed}`)

export async function seedUser(db: DrizzleD1Database, o: Partial<NewUser> = {}): Promise<string> {
  const id = o.id ?? nextId('u')
  await db.insert(users).values({
    loginProvider: 'access',
    externalId: `ext-${id}`,
    email: `${id}@example.com`,
    name: null,
    ...o,
    id,
  })
  return id
}

/** 組織。既定は `team`（何個でも作れる。`instance` は1つだけ、`personal` は持ち主が要る）。 */
export async function seedOrg(db: DrizzleD1Database, o: Partial<NewOrg> = {}): Promise<string> {
  const id = o.id ?? nextId('org')
  await db.insert(orgs).values({ kind: 'team', name: id, ...o, id })
  return id
}

export async function seedMember(
  db: DrizzleD1Database,
  orgId: string,
  userId: string,
  role: OrgRole | 'guest' = 'member',
  o: { removedAt?: number | null } = {},
): Promise<void> {
  await db.insert(orgMembers).values({ orgId, userId, role, removedAt: o.removedAt ?? null })
}

export async function seedFolder(
  db: DrizzleD1Database,
  o: Partial<NewFolder> & { orgId: string; createdBy: string },
): Promise<string> {
  const id = o.id ?? nextId('folder')
  // `project_id`（いちばん上の先祖）は、言わなければ口と同じ形で入れる: いちばん上なら自分、そうでなければ親のもの。
  let projectId = o.projectId
  if (projectId === undefined) {
    const parentId = o.parentId ?? null
    projectId =
      parentId === null
        ? id
        : ((await db.select({ projectId: folders.projectId }).from(folders).where(eq(folders.id, parentId)).get())
            ?.projectId ?? null)
  }
  await db.insert(folders).values({ name: id, ...o, id, projectId })
  return id
}

/** プロジェクトの設定の行（`folderId` は、いちばん上のフォルダ）。言わなければ、今の時刻で共有にしたもの。 */
export async function seedProject(
  db: DrizzleD1Database,
  o: Partial<NewProjectRow> & { folderId: string; sharedBy?: string | null },
): Promise<string> {
  const now = Date.now()
  await db.insert(projects).values({ sharedAt: now, createdAt: now, updatedAt: now, ...o })
  return o.folderId
}

/** プロジェクトのメンバー。 */
export async function seedProjectMember(
  db: DrizzleD1Database,
  o: Partial<NewProjectMemberRow> & {
    projectId: string
    userId: string
    role: NewProjectMemberRow['role']
    addedBy: string
  },
): Promise<void> {
  await db.insert(projectMembers).values({ createdAt: Date.now(), ...o })
}

export async function seedArtifact(
  db: DrizzleD1Database,
  o: Partial<NewArtifact> & { orgId: string; ownerId: string },
): Promise<string> {
  const id = o.id ?? nextId('a')
  const kind = o.kind ?? 'doc'
  await db.insert(artifacts).values({ title: id, ...o, kind, kindLegacy: o.kindLegacy ?? legacyKind(kind), id })
  return id
}

/** 版を1つ足し、`artifacts.current_version` を進める。版の番号は、渡さなければ次の番号。 */
export async function seedVersion(
  db: DrizzleD1Database,
  o: Partial<NewVersion> & { artifactId: string },
): Promise<number> {
  const [{ next }] = await db
    .select({ next: sql<number>`COALESCE(MAX(${versions.versionNo}), 0) + 1`.as('next') })
    .from(versions)
    .where(eq(versions.artifactId, o.artifactId))
  const versionNo = o.versionNo ?? next
  const contentHash = o.contentHash ?? (await fakeHash(`${o.artifactId}:${versionNo}`))
  await db.insert(versions).values({
    rev: versionNo,
    contentFormat: 'yjs-update-v1',
    storageKey: `versions/${contentHash}`,
    sizeBytes: 1,
    actorVia: 'system',
    trigger: 'manual',
    ...o,
    versionNo,
    contentHash,
  })
  await db
    .update(artifacts)
    .set({ currentVersion: sql`MAX(${artifacts.currentVersion}, ${versionNo})` })
    .where(eq(artifacts.id, o.artifactId))
  return versionNo
}

export async function seedAttachment(
  db: DrizzleD1Database,
  o: Partial<NewAttachment> & { artifactId: string },
): Promise<{ id: string; contentHash: string }> {
  const id = o.id ?? nextId('att')
  const contentHash = o.contentHash ?? (await fakeHash(id))
  await db.insert(attachments).values({ mediaType: 'image/png', sizeBytes: 1, ...o, id, contentHash })
  return { id, contentHash }
}

/** 利用者あて（`userId`）か、組織の全員あて（`orgId`）の共有。 */
export async function seedShare(
  db: DrizzleD1Database,
  o: {
    artifactId: string
    createdBy: string
    role?: ShareRole
    userId?: string
    orgId?: string
  } & Partial<Pick<NewShare, 'id' | 'expiresAt' | 'revokedAt' | 'pinnedVersion' | 'subjectType' | 'subjectId'>>,
): Promise<string> {
  const id = o.id ?? nextId('share')
  const subjectType = o.subjectType ?? (o.orgId !== undefined ? 'org' : 'user')
  const subjectId = o.subjectId ?? o.orgId ?? o.userId
  if (subjectId === undefined) throw new Error('seedShare: give userId, orgId or subjectId')
  await db.insert(shares).values({
    id,
    artifactId: o.artifactId,
    subjectType,
    subjectId,
    role: o.role ?? 'viewer',
    pinnedVersion: o.pinnedVersion ?? null,
    expiresAt: o.expiresAt ?? null,
    revokedAt: o.revokedAt ?? null,
    createdBy: o.createdBy,
  })
  return id
}

/** 公開リンク。D1 には印のハッシュだけが入る。返す `token` は、テストが使う元の値。 */
export async function seedLinkShare(
  db: DrizzleD1Database,
  o: { artifactId: string; createdBy: string; token?: string } & Partial<
    Pick<NewShare, 'id' | 'expiresAt' | 'revokedAt' | 'pinnedVersion'>
  >,
): Promise<{ id: string; token: string; tokenHash: string }> {
  const id = o.id ?? nextId('link')
  const token = o.token ?? `tok_${id}`
  const tokenHash = await sha256Hex(token)
  await db.insert(shares).values({
    id,
    artifactId: o.artifactId,
    subjectType: 'link',
    subjectId: null,
    role: 'viewer',
    pinnedVersion: o.pinnedVersion ?? null,
    expiresAt: o.expiresAt ?? null,
    revokedAt: o.revokedAt ?? null,
    linkTokenHash: tokenHash,
    createdBy: o.createdBy,
  })
  return { id, token, tokenHash }
}

/** API キー。既定は、読むと書く、期限は30日後。秘密は入れない（ハッシュだけ）。 */
export async function seedApiKey(
  db: DrizzleD1Database,
  o: { userId: string; scopes?: readonly ApiKeyScope[] } & Partial<Omit<NewApiKeyRow, 'scopes' | 'userId'>>,
): Promise<string> {
  const id = o.id ?? nextId('key')
  const createdAt = o.createdAt ?? Date.now()
  await db.insert(apiKeys).values({
    name: 'test key',
    prefix: 'appk_test',
    hash: await fakeHash(id),
    expiresAt: createdAt + 30 * DAY,
    ...o,
    scopes: [...(o.scopes ?? ['artifacts:read', 'artifacts:write'])],
    createdAt,
    id,
  })
  return id
}

/** OAuth の許可。既定は、読むと書く、期限は30日後。 */
export async function seedOAuthGrant(
  db: DrizzleD1Database,
  o: { userId: string; scopes?: readonly OAuthScope[] } & Partial<Omit<NewOAuthGrantRow, 'scopes' | 'userId'>>,
): Promise<string> {
  const id = o.id ?? nextId('grant')
  const createdAt = o.createdAt ?? Date.now()
  await db.insert(oauthGrants).values({
    clientId: 'client-1',
    resource: 'https://app.example.com/mcp',
    redirectUri: 'http://127.0.0.1/callback',
    expiresAt: createdAt + 30 * DAY,
    ...o,
    scopes: [...(o.scopes ?? ['artifacts:read', 'artifacts:write'])],
    createdAt,
    id,
  })
  return id
}

export async function seedThread(
  db: DrizzleD1Database,
  o: Partial<NewCommentThread> & { artifactId: string; actorUserId: string },
): Promise<string> {
  const id = o.id ?? nextId('thread')
  await db.insert(commentThreads).values({ actorVia: 'session', ...o, id })
  return id
}

export async function seedComment(
  db: DrizzleD1Database,
  o: Partial<NewComment> & { threadId: string; actorUserId: string },
): Promise<string> {
  const id = o.id ?? nextId('comment')
  await db.insert(comments).values({ actorVia: 'session', body: 'hello', ...o, id })
  return id
}

/** 役割ごとの人と、文書2つ（生きているものと、ごみ箱の中のもの）。権限のテストの、いつもの顔ぶれ。 */
export interface Cast {
  orgId: string
  /** 別の組織（`outsider` だけが居る）。 */
  otherOrgId: string
  /** 文書の持ち主。組織では member。 */
  owner: string
  editor: string
  commenter: string
  viewer: string
  /** 組織の管理者（admin）。文書は共有されていない。 */
  admin: string
  /** 組織の owner。文書は共有されていない。 */
  orgOwner: string
  /** 組織のメンバー。文書は共有されていない。 */
  member: string
  /** 別の組織の人。この組織のメンバーではない。 */
  outsider: string
  /** 編集の共有を持ったまま、組織から外された人。 */
  removed: string
  /** 編集の共有を持ったまま、無効にされた人。 */
  inactive: string
  /** ゲスト（組織の外の人）。その人あての共有が、編集・コメント・閲覧。 */
  guestEditor: string
  guestCommenter: string
  guestViewer: string
  /** ゲスト。その人あての共有は無い。 */
  guestNoShare: string
  /** 生きている文書。editor・commenter・viewer・removed・inactive と、ゲストの3人に共有してある。 */
  doc: string
  /** ごみ箱の中の文書。共有は `doc` と同じ。 */
  trashed: string
}

export async function seedCast(db: DrizzleD1Database, o: { now?: number } = {}): Promise<Cast> {
  const now = o.now ?? Date.now()
  const orgId = await seedOrg(db)
  const otherOrgId = await seedOrg(db)
  const people = {
    owner: await seedUser(db),
    editor: await seedUser(db),
    commenter: await seedUser(db),
    viewer: await seedUser(db),
    admin: await seedUser(db),
    orgOwner: await seedUser(db),
    member: await seedUser(db),
    outsider: await seedUser(db),
    removed: await seedUser(db),
    inactive: await seedUser(db, { isActive: false, deactivatedAt: now }),
    guestEditor: await seedUser(db),
    guestCommenter: await seedUser(db),
    guestViewer: await seedUser(db),
    guestNoShare: await seedUser(db),
  }
  for (const who of ['guestEditor', 'guestCommenter', 'guestViewer', 'guestNoShare'] as const) {
    await seedMember(db, orgId, people[who], 'guest')
  }
  for (const who of ['owner', 'editor', 'commenter', 'viewer', 'member', 'inactive'] as const) {
    await seedMember(db, orgId, people[who], 'member')
  }
  await seedMember(db, orgId, people.admin, 'admin')
  await seedMember(db, orgId, people.orgOwner, 'owner')
  await seedMember(db, orgId, people.removed, 'member', { removedAt: now - 1 })
  await seedMember(db, otherOrgId, people.outsider, 'owner')

  const doc = await seedArtifact(db, { orgId, ownerId: people.owner })
  const trashed = await seedArtifact(db, { orgId, ownerId: people.owner, deletedAt: now - 1, deletedBy: people.owner })
  for (const artifactId of [doc, trashed]) {
    await seedShare(db, { artifactId, userId: people.editor, role: 'editor', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.commenter, role: 'commenter', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.viewer, role: 'viewer', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.removed, role: 'editor', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.inactive, role: 'editor', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.guestEditor, role: 'editor', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.guestCommenter, role: 'commenter', createdBy: people.owner })
    await seedShare(db, { artifactId, userId: people.guestViewer, role: 'viewer', createdBy: people.owner })
  }
  return { orgId, otherOrgId, ...people, doc, trashed }
}
