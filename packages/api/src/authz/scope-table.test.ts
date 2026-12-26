// T2b-2（SPEC v06 R1）: 権限の判定（文書・ボードの全部の操作、組織の操作、自分のアカウントの操作）が、前からの範囲の鍵と
// 許可で、`comments:reply` を足す前と1つも変わらないことを、表で確かめる。道具の表（mcp/scope-table.test.ts）の下の層。
//
// 表（`BEFORE`、scope-table.before.json）は、範囲を足す前のコード（main cf4d010）で `T2B2_PRINT=1` で回して取った。行は「役割 × 道 × 範囲」、列は
// 操作、マスは判定の答え（`allow`、`needs_approval:<理由>`、`deny:<理由>`）。前からある操作だけを列にする（足した操作
// `comment.answer` は、comment-reply-scope.test.ts）。公開リンクで共有中の文書（承認の分かれ目）も行に入れる。
import { describe, expect, test } from 'bun:test'
import { ACCOUNT_ACTIONS, type ApiKeyScope, type ArtifactAction, type OAuthScope, ORG_ACTIONS } from '@app/shared'
import { seedApiKey, seedCast, seedLinkShare, seedOAuthGrant } from '../db/seed'
import { makeDb } from '../test/harness'
import { type AccessDecision, type Principal, collectFacts, decideAccount, decideArtifact, decideOrg } from './index'

const OLD_SCOPE_SETS = {
  api_key: [
    ['artifacts:read'],
    ['artifacts:write'],
    ['artifacts:read', 'artifacts:write'],
    ['artifacts:read', 'sharing:write'],
    ['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'],
    ['artifacts:delete'],
  ],
  oauth: [
    ['artifacts:read'],
    ['artifacts:read', 'artifacts:write'],
    ['artifacts:read', 'sharing:write'],
    ['artifacts:read', 'artifacts:write', 'sharing:write', 'offline_access'],
  ],
} as const

/** 範囲を足す前からある、文書・ボードの操作（cf4d010 の ARTIFACT_ACTIONS）。 */
const OLD_ARTIFACT_ACTIONS = [
  'artifact.read',
  'artifact.export',
  'version.read',
  'version.list',
  'room.connect',
  'artifact.duplicate',
  'artifact.pin',
  'comment.read',
  'comment.write',
  'comment.send_to_agent',
  'content.edit',
  'version.create',
  'version.restore',
  'events.read',
  'meta.rename',
  'meta.move',
  'share.view',
  'share.narrow',
  'share.widen',
  'artifact.trash',
  'artifact.restore',
  'artifact.purge',
  'comment.moderate',
  'approval.decide',
  'admin.room_repair',
] as const

/**
 * 名前だけ替えた操作（表の列は前の名前のまま。決まりが変わっていないことを、同じ表で確かめる）。
 * `artifact.pin` → `artifact.star`（SPEC_projects v03 T1）。
 */
const RENAMED: Partial<Record<(typeof OLD_ARTIFACT_ACTIONS)[number], ArtifactAction>> = {
  'artifact.pin': 'artifact.star',
}

const word = (d: AccessDecision) =>
  d.ok ? 'allow' : d.outcome === 'needs_approval' ? `needs_approval:${d.approval}` : `deny:${d.reason}`

/** 範囲を足す前（main cf4d010）の表。`T2B2_PRINT=1` で取った（大きいので、隣の JSON に置く。1行が表の1行）。 */
const BEFORE = (await import('./scope-table.before.json')).default as Record<string, Record<string, string>>

describe('R1: the access decisions for old scope sets are exactly as before comments:reply was added', () => {
  test('every artifact, org and account action × role × via × old scope set', async () => {
    const db = makeDb() as never as Parameters<typeof seedCast>[0]
    const now = Date.now()
    const cast = await seedCast(db, { now })
    // 公開リンクで共有中の、もう1つの文書（承認の分かれ目）。
    const { seedArtifact, seedShare } = await import('../db/seed')
    const shared = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
    for (const [userId, role] of [
      [cast.editor, 'editor'],
      [cast.commenter, 'commenter'],
      [cast.viewer, 'viewer'],
    ] as const) {
      await seedShare(db, { artifactId: shared, userId, role, createdBy: cast.owner })
    }
    await seedLinkShare(db, { artifactId: shared, createdBy: cast.owner })

    const people = { owner: cast.owner, editor: cast.editor, commenter: cast.commenter, viewer: cast.viewer }
    const rows: { name: string; principal: Principal }[] = []
    for (const [role, userId] of Object.entries(people)) {
      rows.push({
        name: `${role} session`,
        principal: { via: 'session', userId, loginProvider: 'access' } as Principal,
      })
      for (const scopes of OLD_SCOPE_SETS.api_key) {
        const id = await seedApiKey(db, { userId, scopes: scopes as readonly ApiKeyScope[], createdAt: now - 1000 })
        rows.push({
          name: `${role} api_key ${scopes.join(' ')}`,
          principal: { via: 'api_key', userId, credentialId: id, scopes: [...scopes] } as Principal,
        })
      }
      for (const scopes of OLD_SCOPE_SETS.oauth) {
        const id = await seedOAuthGrant(db, { userId, scopes: scopes as readonly OAuthScope[], createdAt: now - 1000 })
        rows.push({
          name: `${role} oauth ${scopes.join(' ')}`,
          principal: { via: 'oauth', userId, credentialId: id, scopes: [...scopes], clientId: 'client-1' } as Principal,
        })
      }
    }
    const { facts } = await collectFacts(db, {
      principals: rows.map((r) => r.principal),
      artifactIds: [cast.doc, cast.trashed, shared],
      orgIds: [cast.orgId],
    })
    const table: Record<string, Record<string, string>> = {}
    for (const row of rows) {
      const cells: Record<string, string> = {}
      for (const [label, id] of [
        ['doc', cast.doc],
        ['trashed', cast.trashed],
        ['public', shared],
      ] as const) {
        for (const action of OLD_ARTIFACT_ACTIONS) {
          const current = RENAMED[action] ?? (action as ArtifactAction)
          cells[`${label} ${action}`] = word(decideArtifact(facts, row.principal, id, current, now))
        }
      }
      for (const action of ORG_ACTIONS)
        cells[`org ${action}`] = word(decideOrg(facts, row.principal, cast.orgId, action, now))
      for (const action of ACCOUNT_ACTIONS)
        cells[`account ${action}`] = word(decideAccount(facts, row.principal, action, now))
      table[row.name] = cells
    }
    if (process.env.T2B2_PRINT === '1') {
      console.log(`BEFORE_TABLE ${JSON.stringify(table)}`)
      return
    }
    expect(Object.keys(table).sort()).toEqual(Object.keys(BEFORE).sort())
    for (const [name, cells] of Object.entries(BEFORE)) {
      for (const [column, before] of Object.entries(cells)) {
        expect(`${name} | ${column} | ${table[name]?.[column]}`).toBe(`${name} | ${column} | ${before}`)
      }
    }
  })
})
