// T1-10 が移管と同じ取引に監査記録を足す例。テスト専用。
import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ActorColumns } from '../db/actor'
import {
  type MembershipAudit,
  type MembershipChange,
  type MembershipChangeResult,
  changeMembership as applyMembershipChange,
} from '../db/members'
import { artifacts, auditLog, orgs } from '../db/schema'

export const MEMBERSHIP_AUDIT_ACTIONS = {
  remove: 'org.member.remove',
  guest: 'org.member.to_guest',
  transfer: 'artifact.owner.transfer',
} as const

function auditStatements(
  db: DrizzleD1Database,
  input: MembershipChange,
  { ownedWhere, membershipWhere, ownedCount, now }: MembershipAudit,
) {
  const { orgId, userId, change, transferTo, actor } = input
  const actorColumns = {
    actorVia: sql<ActorColumns['actorVia']>`${actor.actorVia}`.as('actor_via'),
    actorUserId: sql<string | null>`${actor.actorUserId}`.as('actor_user_id'),
    actorCredentialId: sql<string | null>`${actor.actorCredentialId}`.as('actor_credential_id'),
    requestedBy: sql<string | null>`${actor.requestedBy}`.as('requested_by'),
  }
  const newId = sql<string>`lower(hex(randomblob(16)))`
  // 1a. 監査の記録: 移す文書・ボード1つにつき1行。
  const auditTransfers = db.insert(auditLog).select(
    db
      .select({
        id: newId.as('id'),
        orgId: sql<string>`${orgId}`.as('org_id'),
        ...actorColumns,
        action: sql<string>`${MEMBERSHIP_AUDIT_ACTIONS.transfer}`.as('action'),
        targetType: sql<string>`'artifact'`.as('target_type'),
        targetId: sql<string>`"artifacts"."id"`.as('target_id'),
        artifactId: sql<string>`"artifacts"."id"`.as('artifact_id'),
        detail:
          sql<unknown>`json_object('from', ${userId}, 'to', ${transferTo}, 'reason', ${MEMBERSHIP_AUDIT_ACTIONS[change]}, 'trashed', json(CASE WHEN "artifacts"."deleted_at" IS NULL THEN 'false' ELSE 'true' END))`.as(
            'detail',
          ),
        createdAt: sql<number>`${now}`.as('created_at'),
      })
      .from(artifacts)
      .where(ownedWhere),
  )
  // 1b. 監査の記録: 所属の変更の1行（何かが変わるときだけ）。
  const auditChange = db.insert(auditLog).select(
    db
      .select({
        id: newId.as('id'),
        orgId: sql<string>`"orgs"."id"`.as('org_id'),
        ...actorColumns,
        action: sql<string>`${MEMBERSHIP_AUDIT_ACTIONS[change]}`.as('action'),
        targetType: sql<string>`'user'`.as('target_type'),
        targetId: sql<string>`${userId}`.as('target_id'),
        artifactId: sql<null>`NULL`.as('artifact_id'),
        detail: sql<unknown>`json_object('moved', ${ownedCount}, 'to', ${transferTo})`.as('detail'),
        createdAt: sql<number>`${now}`.as('created_at'),
      })
      .from(orgs)
      .where(membershipWhere),
  )
  return [auditTransfers, auditChange] as const
}

export function changeMembership(db: DrizzleD1Database, input: MembershipChange): Promise<MembershipChangeResult> {
  return applyMembershipChange(db, input, (audit) => auditStatements(db, input, audit))
}
