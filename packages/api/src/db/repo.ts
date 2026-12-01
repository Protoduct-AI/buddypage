// 利用者と所属を読む、小さな問い合わせの集まり。
//
// 元にしたもの: Glance の packages/api/src/db/repo.ts（MIT。NOTICE の 1.1）の getUserById と
// isUniqueConstraintError。スペース（slug）・公開範囲の段階・最初の管理者の仕組みに頼る関数は、表が変わったので
// 持ってこなかった（共有の役割の読みは src/authz/resolve.ts、初めて入った人は ./ensure-user.ts）。

import { and, eq, isNull } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { LoginProvider } from '../types'
import { type Org, type OrgMember, type User, orgMembers, orgs, users } from './schema'

/** 利用者の、外に見せてよい項目。 */
export type UserIdentity = Pick<
  User,
  'id' | 'loginProvider' | 'externalId' | 'email' | 'name' | 'avatarUrl' | 'isActive'
>

const IDENTITY_COLUMNS = {
  id: users.id,
  loginProvider: users.loginProvider,
  externalId: users.externalId,
  email: users.email,
  name: users.name,
  avatarUrl: users.avatarUrl,
  isActive: users.isActive,
}

/** 主キーで1行読む。行が無ければ null（消えた利用者は、ログアウトとして扱う）。 */
export async function getUserById(db: DrizzleD1Database, id: string): Promise<UserIdentity | null> {
  const rows = await db.select(IDENTITY_COLUMNS).from(users).where(eq(users.id, id)).limit(1)
  return rows[0] ?? null
}

/** ログインの出どころと、その中の ID で読む。メールでは探さない。 */
export async function getUserByIdentity(
  db: DrizzleD1Database,
  loginProvider: LoginProvider,
  externalId: string,
): Promise<UserIdentity | null> {
  const rows = await db
    .select(IDENTITY_COLUMNS)
    .from(users)
    .where(and(eq(users.loginProvider, loginProvider), eq(users.externalId, externalId)))
    .limit(1)
  return rows[0] ?? null
}

/** 所属（今のメンバーとして入っている組織と、その役割）。 */
export interface Membership {
  orgId: Org['id']
  orgKind: Org['kind']
  orgName: Org['name']
  role: OrgMember['role']
  externalSharingEnabled: Org['externalSharingEnabled']
}

/** その人の所属の全部（外された組織は入らない）。`GET /api/me` が使う。 */
export async function listMemberships(db: DrizzleD1Database, userId: string): Promise<Membership[]> {
  return db
    .select({
      orgId: orgMembers.orgId,
      orgKind: orgs.kind,
      orgName: orgs.name,
      role: orgMembers.role,
      externalSharingEnabled: orgs.externalSharingEnabled,
    })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), isNull(orgMembers.removedAt)))
    .orderBy(orgMembers.createdAt, orgMembers.orgId)
}

/** 一意の決まりにぶつかった、というエラーかどうか（bun:sqlite でも、D1 の包んだエラーでも同じ文が入る）。 */
export function isUniqueConstraintError(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (/unique constraint failed/i.test(e.message)) return true
  }
  return /unique constraint failed/i.test(String(err))
}
