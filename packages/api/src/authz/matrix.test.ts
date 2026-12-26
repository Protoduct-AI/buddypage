import { beforeAll, describe, expect, test } from 'bun:test'
import {
  ACCOUNT_ACTIONS,
  ACCOUNT_ACTION_RULES,
  API_KEY_SCOPES,
  ARTIFACT_ACTIONS,
  ARTIFACT_ACTION_RULES,
  ARTIFACT_ROLES,
  OAUTH_SCOPES,
  ORG_ACTIONS,
  ORG_ACTION_RULES,
  PROJECT_ACTIONS,
  PROJECT_ACTION_RULES,
  canLink,
  canOrgRole,
  canProjectRole,
  canRole,
} from '@app/shared'
import { eq } from 'drizzle-orm'
import {
  type Cast,
  seedApiKey,
  seedArtifact,
  seedCast,
  seedFolder,
  seedLinkShare,
  seedOAuthGrant,
  seedProject,
  seedProjectMember,
  seedShare,
  seedVersion,
} from '../db/seed'
import { orgMembers, orgs } from '../db/schema'
import { type HarnessDb, makeDb } from '../test/harness'
import {
  type Principal,
  authorize,
  authorizeAccount,
  authorizeFolder,
  authorizeLink,
  authorizeOrg,
  denyResponse,
} from './index'

// SPEC 9.1 の表（役割ごとの「できる・できない」）を、そのままテストの表にしたもの。
//
// 下の3つの表（GRID、VIA_GRID、ORG_GRID）は、SPEC を読んで、**このファイルに手で書いた**もの。
// @app/shared の roles.ts（本体と画面が使う表）から作っていない。だから、roles.ts の1マスを変えると、ここが落ちる
// （変えるなら、SPEC と、この表と、roles.ts の3つを一緒に変える）。
//
// 見張ること:
//   1. マスの抜けが無い（操作 × 役割 の全部のマスが、表にある。操作を足したら、ここに行を足さないと落ちる）。
//   2. roles.ts の表が、この表と同じ。
//   3. 本物の判定（D1 の材料集め → 純粋な関数）が、この表と同じ答えを出す。

const NOW = 1_800_000_000_000

/** 縦棒で区切った表を読む。1行目は見出し。 */
function parseGrid(text: string): { columns: string[]; rows: Map<string, Record<string, string>> } {
  const lines = text
    .trim()
    .split('\n')
    .map((line) => line.split('|').map((cell) => cell.trim()))
  const [head, ...body] = lines
  const columns = head.slice(1)
  const rows = new Map<string, Record<string, string>>()
  for (const cells of body) {
    if (cells.length !== head.length)
      throw new Error(`row "${cells[0]}" has ${cells.length - 1} cells, not ${columns.length}`)
    if (rows.has(cells[0])) throw new Error(`row "${cells[0]}" is written twice`)
    rows.set(cells[0], Object.fromEntries(columns.map((column, i) => [column, cells[i + 1]])))
  }
  return { columns, rows }
}

// ---------------------------------------------------------------------------------------------
// 表1: 役割 × 操作（SPEC 9.1）。o＝できる、x＝できない。人（セッション）から。
//
//   viewer・commenter・editor・owner … 文書・ボードに対する役割
//   org_admin … 組織の管理者（その文書は共有されていない）
//   guest_viewer・guest_commenter・guest_editor … ゲスト（組織の外の人）で、その人あて（指名）の共有がある
//   guest_org … ゲストで、「組織の全員」あての共有しか無い（ゲストには効かない）
//   link      … 公開リンクだけで来た人（リンクが指す版に限る）
// ---------------------------------------------------------------------------------------------
const GRID = parseGrid(`
操作                    | viewer | commenter | editor | owner | org_admin | guest_viewer | guest_commenter | guest_editor | guest_org | link
artifact.read          |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  x
artifact.export        |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  x
version.read           |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  o
version.list           |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  x
room.connect           |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  x
artifact.duplicate     |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  x
artifact.star          |   o    |     o     |   o    |   o   |     x     |      o       |        o        |      o       |     x     |  x
comment.read           |   x    |     o     |   o    |   o   |     x     |      x       |        o        |      o       |     x     |  x
comment.write          |   x    |     o     |   o    |   o   |     x     |      x       |        o        |      o       |     x     |  x
comment.answer         |   x    |     o     |   o    |   o   |     x     |      x       |        o        |      o       |     x     |  x
comment.send_to_agent  |   x    |     o     |   o    |   o   |     x     |      x       |        o        |      o       |     x     |  x
content.edit           |   x    |     x     |   o    |   o   |     x     |      x       |        x        |      o       |     x     |  x
version.create         |   x    |     x     |   o    |   o   |     x     |      x       |        x        |      o       |     x     |  x
version.restore        |   x    |     x     |   o    |   o   |     x     |      x       |        x        |      o       |     x     |  x
events.read            |   x    |     x     |   o    |   o   |     x     |      x       |        x        |      o       |     x     |  x
meta.rename            |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
meta.move              |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
share.view             |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
share.narrow           |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
share.widen            |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
artifact.trash         |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
artifact.restore       |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
artifact.purge         |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
comment.moderate       |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
approval.decide        |   x    |     x     |   x    |   o   |     x     |      x       |        x        |      x       |     x     |  x
admin.room_repair      |   x    |     x     |   x    |   x   |     o     |      x       |        x        |      x       |     x     |  x
`)
/** ごみ箱の中のものに対する操作（ほかの操作は、生きている文書で確かめる）。 */
const ON_TRASHED = new Set(['artifact.restore', 'artifact.purge'])
const ROLE_COLUMNS = ['viewer', 'commenter', 'editor', 'owner'] as const
const GUEST_COLUMNS = ['guest_viewer', 'guest_commenter', 'guest_editor'] as const

// ---------------------------------------------------------------------------------------------
// 表2: 道（via）× 操作（SPEC 7.3、7.4、9.1 の「エージェント（OAuth）」「API キー」）。持ち主の鍵・許可から。
//
//   scope     … 要る権限の言葉（- は、言葉が無い。a/b は、どちらか1つでよい。T2b-2 の comment.answer）
//   api_key・oauth … allow＝範囲があれば通す、approval＝人の承認が要る、
//                    if_public＝公開リンクで共有中のときだけ承認が要る、
//                    session＝人だけ（403 session_required）、never＝範囲があっても通さない（403 agent_not_allowed）、
//                    no_scope＝その道では、要る言葉を持てない（403 scope_missing）
// ---------------------------------------------------------------------------------------------
const VIA_GRID = parseGrid(`
操作                  | scope            | api_key   | oauth
artifact.read         | artifacts:read   | allow     | allow
artifact.export       | artifacts:read   | allow     | allow
version.read          | artifacts:read   | allow     | allow
version.list          | artifacts:read   | allow     | allow
room.connect          | -                | session   | session
artifact.duplicate    | artifacts:write  | allow     | allow
artifact.star         | artifacts:write  | allow     | allow
comment.read          | artifacts:read   | allow     | allow
comment.write         | artifacts:write  | allow     | allow
comment.answer        | artifacts:write/comments:reply | allow | allow
comment.send_to_agent | artifacts:write  | allow     | allow
content.edit          | artifacts:write  | if_public | if_public
version.create        | artifacts:write  | allow     | allow
version.restore       | artifacts:write  | if_public | if_public
events.read           | artifacts:read   | allow     | allow
meta.rename           | artifacts:write  | allow     | allow
meta.move             | artifacts:write  | allow     | allow
share.view            | artifacts:read   | allow     | allow
share.narrow          | sharing:write    | allow     | allow
share.widen           | sharing:write    | approval  | approval
artifact.trash        | artifacts:delete | allow     | never
artifact.restore      | artifacts:delete | allow     | never
artifact.purge        | -                | session   | session
comment.moderate      | -                | session   | session
approval.decide       | -                | session   | session
admin.room_repair     | -                | session   | session
`)

// ---------------------------------------------------------------------------------------------
// 表3: 組織の役割 × 組織に対する操作（SPEC 9.1「組織の管理者」「ゲスト」、5.2 の folders「メンバー」）。
// ゲストは、組織に対する操作を1つもできない（作れない。フォルダとメンバーの一覧は見えない）。
// ---------------------------------------------------------------------------------------------
const ORG_GRID = parseGrid(`
操作                  | guest | member | admin | owner | scope           | api_key | oauth
org.read             |   x   |   o    |   o   |   o   | artifacts:read  | allow   | allow
org.members.read     |   x   |   o    |   o   |   o   | artifacts:read  | allow   | allow
folder.read          |   x   |   o    |   o   |   o   | artifacts:read  | allow   | allow
folder.manage        |   x   |   o    |   o   |   o   | artifacts:write | allow   | allow
artifact.create      |   x   |   o    |   o   |   o   | artifacts:write | allow   | allow
org.members.manage   |   x   |   x    |   o   |   o   | -               | session | session
org.settings.manage  |   x   |   x    |   o   |   o   | -               | session | session
org.audit.read       |   x   |   x    |   o   |   o   | -               | session | session
org.artifacts.reassign |   x   |   x    |   o   |   o   | -               | session | session
`)

const ACCOUNT_GRID = parseGrid(`
操作               | scope | api_key | oauth
api_key.manage     | -     | session | session
oauth_grant.manage | -     | session | session
account.read       | -     | allow   | allow
`)

const session = (userId: string) => ({ via: 'session', userId, loginProvider: 'access' }) as const
const sameMembers = (a: Iterable<string>, b: Iterable<string>) => expect([...a].sort()).toEqual([...b].sort())

describe('SPEC 9.1 — the tables have no missing cell', () => {
  test('every artifact action has a row in both tables, and no row is unknown', () => {
    sameMembers(GRID.rows.keys(), ARTIFACT_ACTIONS)
    sameMembers(VIA_GRID.rows.keys(), ARTIFACT_ACTIONS)
    expect(GRID.columns).toEqual([...ROLE_COLUMNS, 'org_admin', ...GUEST_COLUMNS, 'guest_org', 'link'])
    expect([...ROLE_COLUMNS]).toEqual([...ARTIFACT_ROLES])
  })

  test('every org action and every account action has a row', () => {
    sameMembers(ORG_GRID.rows.keys(), ORG_ACTIONS)
    sameMembers(ACCOUNT_GRID.rows.keys(), ACCOUNT_ACTIONS)
  })

  test('every cell is filled with a known mark', () => {
    for (const row of GRID.rows.values()) for (const cell of Object.values(row)) expect(['o', 'x']).toContain(cell)
    const via = ['allow', 'approval', 'if_public', 'session', 'never']
    for (const grid of [VIA_GRID, ORG_GRID, ACCOUNT_GRID]) {
      for (const row of grid.rows.values()) {
        expect(via).toContain(row.api_key)
        expect(via).toContain(row.oauth)
        for (const word of (row.scope ?? '').split('/')) {
          expect(word === '-' || [...API_KEY_SCOPES, ...OAUTH_SCOPES].includes(word as never)).toBe(true)
        }
      }
    }
    // 表1のマスの数: 操作 × 10列。
    expect([...GRID.rows.values()].flatMap((row) => Object.values(row)).length).toBe(ARTIFACT_ACTIONS.length * 10)
  })
})

describe('SPEC 9.1 — the shared table (what the screens read) says the same', () => {
  for (const [action, row] of GRID.rows) {
    test(`${action}`, () => {
      for (const role of ROLE_COLUMNS)
        expect(`${role}:${canRole(role, action as never)}`).toBe(`${role}:${row[role] === 'o'}`)
      expect(ARTIFACT_ACTION_RULES[action as keyof typeof ARTIFACT_ACTION_RULES].orgAdmin).toBe(row.org_admin === 'o')
      expect(canLink(action as never)).toBe(row.link === 'o')
      expect(canRole(null, action as never)).toBe(false)
    })
  }

  const viaWord = (rule: { scope: string | null; apiKey: string; oauth: string }, via: 'apiKey' | 'oauth') =>
    rule[via] === 'deny'
      ? rule.scope === null
        ? 'session'
        : 'never'
      : rule[via] === 'approval_if_public'
        ? 'if_public'
        : rule[via]

  test('the via rules (scope, API key, OAuth) say the same', () => {
    const all = { ...ARTIFACT_ACTION_RULES, ...ORG_ACTION_RULES, ...ACCOUNT_ACTION_RULES }
    for (const grid of [VIA_GRID, ORG_GRID, ACCOUNT_GRID]) {
      for (const [action, row] of grid.rows) {
        const rule = all[action as keyof typeof all]
        const orScope = 'orScope' in rule ? `/${rule.orScope}` : ''
        expect(`${action} scope ${rule.scope ?? '-'}${orScope}`).toBe(`${action} scope ${row.scope}`)
        expect(`${action} api_key ${viaWord(rule, 'apiKey')}`).toBe(`${action} api_key ${row.api_key}`)
        expect(`${action} oauth ${viaWord(rule, 'oauth')}`).toBe(`${action} oauth ${row.oauth}`)
      }
    }
  })

  test('the org roles say the same', () => {
    for (const [action, row] of ORG_GRID.rows) {
      for (const role of ['guest', 'member', 'admin', 'owner'] as const) {
        expect(`${action} ${role}:${canOrgRole(role, action as never)}`).toBe(`${action} ${role}:${row[role] === 'o'}`)
      }
      expect(canOrgRole(null, action as never)).toBe(false)
    }
  })
})

describe('SPEC 9.1 — the real decision (D1 facts → the pure function) gives the answer in the table', () => {
  let db: HarnessDb
  let cast: Cast
  beforeAll(async () => {
    db = makeDb()
    cast = await seedCast(db, { now: NOW })
    // 「組織の全員」に編集で共有した文書（生きているものと、ごみ箱の中のもの）。ゲストには効かない。
    orgWide = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
    orgWideTrashed = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, deletedAt: NOW - 1 })
    for (const artifactId of [orgWide, orgWideTrashed]) {
      await seedShare(db, { artifactId, orgId: cast.orgId, role: 'editor', createdBy: cast.owner })
    }
  })
  let orgWide: string
  let orgWideTrashed: string

  /** 列ごとの、人と、その人に確かめる文書（生きているもの、ごみ箱の中のもの）。 */
  const people = (): Record<string, [string, string, string]> => ({
    viewer: [cast.viewer, cast.doc, cast.trashed],
    commenter: [cast.commenter, cast.doc, cast.trashed],
    editor: [cast.editor, cast.doc, cast.trashed],
    owner: [cast.owner, cast.doc, cast.trashed],
    org_admin: [cast.admin, cast.doc, cast.trashed],
    guest_viewer: [cast.guestViewer, cast.doc, cast.trashed],
    guest_commenter: [cast.guestCommenter, cast.doc, cast.trashed],
    guest_editor: [cast.guestEditor, cast.doc, cast.trashed],
    guest_org: [cast.guestNoShare, orgWide, orgWideTrashed],
  })

  for (const [action, row] of GRID.rows) {
    test(`${action}: viewer ${row.viewer} / commenter ${row.commenter} / editor ${row.editor} / owner ${row.owner} / org admin ${row.org_admin} / guest (viewer ${row.guest_viewer}, commenter ${row.guest_commenter}, editor ${row.guest_editor}, org share only ${row.guest_org})`, async () => {
      for (const [column, [userId, live, trashed]] of Object.entries(people())) {
        const artifactId = ON_TRASHED.has(action) ? trashed : live
        const decision = await authorize(db, session(userId), artifactId, action as never, NOW)
        expect(`${column}:${decision.ok}`).toBe(`${column}:${row[column] === 'o'}`)
        if (decision.ok) continue
        // 断り方: 役割がある人は 403（役割が足りない）。役割が無い人（共有されていない管理者）は 404。
        expect(decision.outcome).toBe('deny')
        if (decision.outcome !== 'deny') continue
        if (column === 'org_admin' || column === 'guest_org')
          expect(`${column}:${decision.status}:${decision.detail}`).toBe(`${column}:404:no_role`)
        else if (ON_TRASHED.has(action))
          expect(`${column}:${decision.status}:${decision.detail}`).toBe(`${column}:404:trashed`)
        else expect(`${column}:${decision.status}:${decision.reason}`).toBe(`${column}:403:role_insufficient`)
      }
    })
  }

  test('the org-wide share does reach a member (so the guest column is refused because of being a guest)', async () => {
    expect(await authorize(db, session(cast.member), orgWide, 'content.edit', NOW)).toMatchObject({
      ok: true,
      role: 'editor',
    })
    expect(await authorize(db, session(cast.guestNoShare), orgWide, 'artifact.read', NOW)).toMatchObject({
      ok: false,
      status: 404,
      detail: 'no_role',
    })
    // ゲストでも、その人あての共有を足せば、その文書だけ使える。
    await seedShare(db, { artifactId: orgWide, userId: cast.guestViewer, role: 'viewer', createdBy: cast.owner })
    expect(await authorize(db, session(cast.guestViewer), orgWide, 'artifact.read', NOW)).toMatchObject({
      ok: true,
      role: 'viewer',
    })
    expect(await authorize(db, session(cast.guestViewer), orgWide, 'content.edit', NOW)).toMatchObject({
      ok: false,
      status: 403,
    })
  })

  test('a guest is never an owner: a guest who owns an artifact (was a member when they made it) can do nothing with it', async () => {
    const mine = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.guestNoShare })
    const mineTrashed = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.guestNoShare, deletedAt: NOW - 1 })
    for (const action of ARTIFACT_ACTIONS) {
      for (const artifactId of [mine, mineTrashed]) {
        expect(await authorize(db, session(cast.guestNoShare), artifactId, action, NOW)).toMatchObject({
          ok: false,
          status: 404,
        })
      }
    }
  })

  test('while the org has external sharing off, a guest can do nothing — every action, every guest; on again resumes', async () => {
    const db2 = makeDb()
    const c = await seedCast(db2, { now: NOW })
    const guests = [c.guestViewer, c.guestCommenter, c.guestEditor, c.guestNoShare]
    const allowed = async () => {
      const out: string[] = []
      for (const userId of guests) {
        for (const action of ARTIFACT_ACTIONS) {
          for (const artifactId of [c.doc, c.trashed]) {
            const decision = await authorize(db2, session(userId), artifactId, action, NOW)
            if (decision.ok) out.push(`${userId} ${action}`)
            else if (userId !== c.guestNoShare && decision.outcome === 'deny') stopped.add(decision.detail)
          }
        }
      }
      return out
    }
    const stopped = new Set<string>()
    const before = await allowed()
    expect(before.length).toBeGreaterThan(20)

    await db2.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, c.orgId))
    stopped.clear()
    expect(await allowed()).toEqual([])
    // 断る理由は1つ（外部共有がオフ）。外への答えは、無い文書と同じ 404。
    expect([...stopped]).toEqual(['external_sharing_off'])
    const refused = await authorize(db2, session(c.guestEditor), c.doc, 'artifact.read', NOW)
    const missing = await authorize(db2, session(c.guestEditor), 'no-such-artifact', 'artifact.read', NOW)
    if (!refused.ok && !missing.ok) expect(denyResponse(refused)).toEqual(denyResponse(missing))
    // メンバーは、止まらない。
    expect((await authorize(db2, session(c.editor), c.doc, 'content.edit', NOW)).ok).toBe(true)
    expect((await authorize(db2, session(c.owner), c.doc, 'share.widen', NOW)).ok).toBe(true)

    await db2.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, c.orgId))
    expect(await allowed()).toEqual(before)
  })

  test('a removed guest can do nothing, share or not', async () => {
    const db2 = makeDb()
    const c = await seedCast(db2, { now: NOW })
    expect((await authorize(db2, session(c.guestEditor), c.doc, 'content.edit', NOW)).ok).toBe(true)
    await db2
      .update(orgMembers)
      .set({ removedAt: NOW - 1 })
      .where(eq(orgMembers.userId, c.guestEditor))
    for (const action of ARTIFACT_ACTIONS) {
      expect(await authorize(db2, session(c.guestEditor), c.doc, action, NOW)).toMatchObject({
        ok: false,
        status: 404,
        detail: 'not_member',
      })
    }
  })

  test('org owner without a share is treated like the org admin: only the room repair', async () => {
    for (const [action, row] of GRID.rows) {
      const artifactId = ON_TRASHED.has(action) ? cast.trashed : cast.doc
      const decision = await authorize(db, session(cast.orgOwner), artifactId, action as never, NOW)
      expect(`${action}:${decision.ok}`).toBe(`${action}:${row.org_admin === 'o'}`)
    }
  })

  test('a member without a share, a person of another org, a removed member, a deactivated user: nothing at all', async () => {
    for (const action of ARTIFACT_ACTIONS) {
      for (const artifactId of [cast.doc, cast.trashed]) {
        for (const [who, userId, status] of [
          ['member', cast.member, 404],
          ['outsider', cast.outsider, 404],
          ['removed', cast.removed, 404],
          ['inactive', cast.inactive, 403],
        ] as const) {
          const decision = await authorize(db, session(userId), artifactId, action, NOW)
          expect(`${who} ${action}: ${decision.ok}`).toBe(`${who} ${action}: false`)
          if (decision.outcome === 'deny')
            expect(`${who} ${action}: ${decision.status}`).toBe(`${who} ${action}: ${status}`)
        }
      }
    }
  })

  test('in the trash, every action that is not for the trash is refused for everyone — the owner too', async () => {
    for (const action of ARTIFACT_ACTIONS) {
      if (ON_TRASHED.has(action)) continue
      for (const userId of [cast.owner, cast.editor, cast.commenter, cast.viewer, cast.admin]) {
        const decision = await authorize(db, session(userId), cast.trashed, action, NOW)
        expect(`${action}: ${decision.ok}`).toBe(`${action}: false`)
        if (decision.outcome === 'deny') expect(decision.status).toBe(404)
      }
    }
  })

  test('the trash actions do not apply to an artifact that is not in the trash', async () => {
    for (const action of ON_TRASHED) {
      const decision = await authorize(db, session(cast.owner), cast.doc, action as never, NOW)
      expect(decision).toMatchObject({ ok: false, status: 404, detail: 'not_trashed' })
    }
  })
})

describe('SPEC 9.1 — public link only: the version the link points to, and nothing else', () => {
  test('the link column has exactly one "o": reading a saved version', () => {
    const allowed = [...GRID.rows].filter(([, row]) => row.link === 'o').map(([action]) => action)
    expect(allowed).toEqual(['version.read'])
  })

  test('a live link gives one version number; the visitor has no principal, so no other action can be asked', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await seedVersion(db, { artifactId: cast.doc })
    const link = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    const decision = await authorizeLink(db, link.tokenHash, NOW)
    expect(decision).toEqual({ ok: true, shareId: link.id, artifactId: cast.doc, versionNo: 1, expiresAt: null })
    // リンクの印は「誰か」ではない。印を利用者の ID として出しても、どの操作も 401。
    for (const action of ARTIFACT_ACTIONS) {
      const asPerson = await authorize(db, session(link.token), cast.doc, action, NOW)
      expect(asPerson).toMatchObject({ ok: false, status: 401, detail: 'user_unknown' })
    }
  })
})

describe('SPEC 7.3 / 7.4 / 9.1 — API key and OAuth: the issuer’s rights and the scopes, overlapped', () => {
  let db: HarnessDb
  let cast: Cast
  beforeAll(async () => {
    db = makeDb()
    cast = await seedCast(db, { now: NOW })
  })

  const expectVia = (label: string, decision: Awaited<ReturnType<typeof authorize>>, word: string) => {
    const got =
      decision.outcome === 'allow'
        ? 'allow'
        : decision.outcome === 'needs_approval'
          ? `approval:${decision.approval}`
          : `${decision.status}:${decision.reason}`
    const want = {
      allow: 'allow',
      approval: 'approval:share_widen',
      if_public: 'allow',
      session: '403:session_required',
      never: '403:agent_not_allowed',
    }[word]
    expect(`${label} → ${got}`).toBe(`${label} → ${want}`)
  }

  for (const via of ['api_key', 'oauth'] as const) {
    const allScopes = via === 'api_key' ? API_KEY_SCOPES : OAUTH_SCOPES
    const makePerson = async (userId: string, scopes: readonly string[], stored: readonly string[] = scopes) => {
      const credentialId =
        via === 'api_key'
          ? await seedApiKey(db, { userId, scopes: stored as never, createdAt: NOW - 1000 })
          : await seedOAuthGrant(db, { userId, scopes: stored as never, createdAt: NOW - 1000 })
      return via === 'api_key'
        ? ({ via, userId, credentialId, scopes } as never)
        : ({ via, userId, credentialId, scopes, clientId: 'client-1' } as never)
    }

    describe(via, () => {
      for (const [action, row] of VIA_GRID.rows) {
        test(`${action}: with every scope → ${row[via]}; without "${row.scope}" → refused`, async () => {
          const artifactId = ON_TRASHED.has(action) ? cast.trashed : cast.doc
          // 役割は足りている人の鍵・許可で確かめる（持ち主。管理者だけの操作は、管理者）。
          const issuer = GRID.rows.get(action)?.owner === 'o' ? cast.owner : cast.admin
          const full = await makePerson(issuer, allScopes)
          // その道で持てない言葉が要る操作（OAuth の削除）は、範囲を全部持っていても、通らない。
          // 要る言葉（a/b は、どちらか1つでよい。T2b-2 の comment.answer）。
          const words = row.scope === '-' ? [] : row.scope.split('/')
          const canHold = row.scope === '-' || words.every((w) => (allScopes as readonly string[]).includes(w))
          expect(canHold || row[via] === 'never').toBe(true)
          expectVia(`${via} ${action}`, await authorize(db, full, artifactId, action as never, NOW), row[via])

          if (row.scope === '-' || row[via] === 'never') return
          // 要る言葉だけを抜くと、断る（403 scope_missing。足りない言葉つき。どちらか1つでよい操作は、両方を抜く）。
          const without = await makePerson(
            issuer,
            allScopes.filter((s) => !words.includes(s)),
          )
          expect(await authorize(db, without, artifactId, action as never, NOW)).toMatchObject({
            ok: false,
            status: 403,
            reason: 'scope_missing',
            scope: words[0],
          })
          // どちらか1つでよい操作は、どちらか1つだけを残すと、通る。
          for (const word of words.length > 1 ? words : []) {
            const one = await makePerson(
              issuer,
              allScopes.filter((s) => !words.includes(s) || s === word),
            )
            expectVia(
              `${via} ${action} with only ${word}`,
              await authorize(db, one, artifactId, action as never, NOW),
              row[via],
            )
          }
          // 「誰か」が言葉を持ってきても、保存してある範囲に無ければ、断る（重なる所だけ）。
          const widerThanStored = await makePerson(
            issuer,
            allScopes,
            allScopes.filter((s) => !words.includes(s)),
          )
          expect(await authorize(db, widerThanStored, artifactId, action as never, NOW)).toMatchObject({
            ok: false,
            reason: 'scope_missing',
          })
        })
      }

      test('never more than the person who issued it: a viewer’s credential cannot edit, whatever its scopes', async () => {
        const person = await makePerson(cast.viewer, allScopes)
        expect(await authorize(db, person, cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true, role: 'viewer' })
        for (const action of [
          'content.edit',
          'comment.write',
          'meta.rename',
          'share.widen',
          'artifact.trash',
        ] as const) {
          expect(await authorize(db, person, cast.doc, action, NOW)).toMatchObject({
            ok: false,
            status: 403,
            reason: 'role_insufficient',
          })
        }
        // 共有されていない人の鍵・許可は、範囲が全部あっても、文書があることも分からない。
        const stranger = await makePerson(cast.member, allScopes)
        for (const action of ARTIFACT_ACTIONS) {
          expect(await authorize(db, stranger, cast.doc, action, NOW)).toMatchObject({ ok: false, status: 404 })
        }
      })

      test('org actions and account actions follow the table', async () => {
        const admin = await makePerson(cast.admin, allScopes)
        for (const [action, row] of ORG_GRID.rows) {
          expectVia(`${via} ${action}`, await authorizeOrg(db, admin, cast.orgId, action as never, NOW), row[via])
        }
        for (const [action, row] of ACCOUNT_GRID.rows) {
          expectVia(`${via} ${action}`, await authorizeAccount(db, admin, action as never, NOW), row[via])
        }
        // 範囲が空でも、自分がだれかは読める。鍵を作る・消すは、範囲が全部あってもできない。
        const empty = await makePerson(cast.admin, [])
        expect((await authorizeAccount(db, empty, 'account.read', NOW)).ok).toBe(true)
        expect(await authorizeAccount(db, admin, 'api_key.manage', NOW)).toMatchObject({
          ok: false,
          status: 403,
          reason: 'session_required',
        })
      })
    })
  }

  // SPEC 7.4: 「公開共有中」＝取り消されておらず、期限の内の公開リンクが、1つでもあること。
  test('changing a publicly shared artifact needs a person’s approval — while a live public link exists', async () => {
    const db2 = makeDb()
    const c = await seedCast(db2, { now: NOW })
    const key = {
      via: 'api_key',
      userId: c.editor,
      credentialId: await seedApiKey(db2, { userId: c.editor, createdAt: NOW - 1000 }),
      scopes: ['artifacts:read', 'artifacts:write'],
    } as never
    const grant = {
      via: 'oauth',
      userId: c.editor,
      credentialId: await seedOAuthGrant(db2, { userId: c.editor, createdAt: NOW - 1000 }),
      clientId: 'client-1',
      scopes: ['artifacts:read', 'artifacts:write'],
    } as never
    const ask = (action: 'content.edit' | 'version.restore' | 'comment.write', who: never = key) =>
      authorize(db2, who, c.doc, action, NOW)
    const needsApproval = { ok: false, outcome: 'needs_approval', approval: 'public_content_change' }

    // 公開リンクが無い: 承認は要らない。ゲストや、指名の共有があるだけでは、公開共有中と数えない
    // （顔ぶれの文書には、メンバー3人とゲスト3人への指名の共有が、もう付いている）。
    expect((await ask('content.edit')).outcome).toBe('allow')
    await seedShare(db2, { artifactId: c.doc, orgId: c.orgId, role: 'viewer', createdBy: c.owner })
    expect((await ask('content.edit')).outcome).toBe('allow')
    // 取り消したリンク、期限の切れたリンクは、数えない。
    await seedLinkShare(db2, { artifactId: c.doc, createdBy: c.owner, revokedAt: NOW - 1 })
    await seedLinkShare(db2, { artifactId: c.doc, createdBy: c.owner, expiresAt: NOW })
    expect((await ask('content.edit')).outcome).toBe('allow')

    const link = await seedLinkShare(db2, { artifactId: c.doc, createdBy: c.owner, expiresAt: NOW + 1000 })
    for (const action of ['content.edit', 'version.restore'] as const) {
      expect(await ask(action)).toMatchObject(needsApproval)
      expect(await ask(action, grant)).toMatchObject(needsApproval)
    }
    // 承認が要るのは、本文を変える操作だけ。人が自分で編集するときは、要らない。
    expect((await ask('comment.write')).outcome).toBe('allow')
    expect((await authorize(db2, session(c.editor), c.doc, 'content.edit', NOW)).outcome).toBe('allow')
    // ほかの文書の公開リンクは、関係ない。
    const other = await seedArtifact(db2, { orgId: c.orgId, ownerId: c.editor })
    expect((await authorize(db2, key, other, 'content.edit', NOW)).outcome).toBe('allow')

    // リンクの期限が来たら、公開共有中ではない。
    expect((await authorize(db2, key, c.doc, 'content.edit', NOW + 1000)).outcome).toBe('allow')
    expect(link.id).toBeTruthy()
  })

  // コードレビュー1回目の指摘: 外部共有を止めている間の変更が、承認なしで公開される。
  test('external sharing off does not lift the approval: the link is unreadable now, but the change would be public when it is on again', async () => {
    const db2 = makeDb()
    const c = await seedCast(db2, { now: NOW })
    await seedVersion(db2, { artifactId: c.doc })
    const link = await seedLinkShare(db2, { artifactId: c.doc, createdBy: c.owner })
    const key = {
      via: 'api_key',
      userId: c.editor,
      credentialId: await seedApiKey(db2, { userId: c.editor, createdAt: NOW - 1000 }),
      scopes: ['artifacts:read', 'artifacts:write'],
    } as never
    const needsApproval = { ok: false, outcome: 'needs_approval', approval: 'public_content_change' }
    expect(await authorize(db2, key, c.doc, 'content.edit', NOW)).toMatchObject(needsApproval)

    await db2.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, c.orgId))
    // リンクからは、いまは読めない。
    expect(await authorizeLink(db2, link.tokenHash, NOW)).toMatchObject({ ok: false, detail: 'external_sharing_off' })
    // それでも、エージェントの変更には、承認が要る（オンに戻したとき、その変更が公開されるから）。
    for (const action of ['content.edit', 'version.restore'] as const) {
      expect(await authorize(db2, key, c.doc, action, NOW)).toMatchObject(needsApproval)
    }

    await db2.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, c.orgId))
    expect((await authorizeLink(db2, link.tokenHash, NOW)).ok).toBe(true)
    expect(await authorize(db2, key, c.doc, 'content.edit', NOW)).toMatchObject(needsApproval)
  })

  test('needs_approval is not "ok": a caller that only checks `ok` does not perform the change', async () => {
    const key = {
      via: 'api_key',
      userId: cast.owner,
      credentialId: await seedApiKey(db, { userId: cast.owner, scopes: [...API_KEY_SCOPES], createdAt: NOW - 1000 }),
      scopes: [...API_KEY_SCOPES],
    } as never
    const decision = await authorize(db, key, cast.doc, 'share.widen', NOW)
    expect(decision.ok).toBe(false)
    expect(decision.outcome).toBe('needs_approval')
    if (!decision.ok)
      expect(denyResponse(decision)).toMatchObject({ status: 403, body: { error: 'approval_required' } })
    // 狭める変更は、承認なしで通る。
    expect((await authorize(db, key, cast.doc, 'share.narrow', NOW)).ok).toBe(true)
  })
})

describe('SPEC 9.1 — organization roles', () => {
  let db: HarnessDb
  let cast: Cast
  beforeAll(async () => {
    db = makeDb()
    cast = await seedCast(db, { now: NOW })
  })

  for (const [action, row] of ORG_GRID.rows) {
    test(`${action}: guest ${row.guest} / member ${row.member} / admin ${row.admin} / owner ${row.owner}`, async () => {
      for (const [column, userId] of [
        // ゲストは、その人あての共有があっても、組織に対する操作はできない。
        ['guest', cast.guestEditor],
        ['member', cast.member],
        ['admin', cast.admin],
        ['owner', cast.orgOwner],
      ] as const) {
        const decision = await authorizeOrg(db, session(userId), cast.orgId, action as never, NOW)
        expect(`${column}:${decision.ok}`).toBe(`${column}:${row[column] === 'o'}`)
        if (decision.outcome === 'deny') expect(decision).toMatchObject({ status: 403, reason: 'role_insufficient' })
      }
      // メンバーでない人・外された人には、組織があることも見せない。無効な人は 403。
      for (const userId of [cast.outsider, cast.removed]) {
        expect(await authorizeOrg(db, session(userId), cast.orgId, action as never, NOW)).toMatchObject({
          ok: false,
          status: 404,
          detail: 'not_member',
        })
      }
      expect(await authorizeOrg(db, session(cast.inactive), cast.orgId, action as never, NOW)).toMatchObject({
        ok: false,
        status: 403,
        reason: 'user_inactive',
      })
    })
  }
})

// ---------------------------------------------------------------------------------------------
// 表4: プロジェクトの役割 × フォルダ（プロジェクトそのもの、中のフォルダ）に対する操作（SPEC_projects v07 の 9.1、5.3、5.5）。
// 人（セッション）から。
//
//   manager〜viewer … 共有のプロジェクトのメンバー（組織ではメンバー）
//   guest_editor・guest_viewer … 共有のプロジェクトのメンバーのゲスト
//   org_admin       … メンバーでない組織の管理者（管理の人が居るプロジェクト）
//   admin_unmanaged … メンバーでない組織の管理者（管理の人が居なくなったプロジェクト）
//   admin_member_unmanaged … 編集の役割で入っている組織の管理者（管理の人が居なくなったプロジェクト。v07 の 9.1）
//   organize        … 整理だけのプロジェクトでの、組織のメンバー（今のフォルダと同じ）
//   guest_organize  … 整理だけのプロジェクトでの、ゲスト
//   paused          … 共有が止まっているプロジェクトの管理の人（p＝409 project_paused）
//   admin_unmanaged_paused … 管理の人が居なくなって、共有も止まっているプロジェクトの、メンバーでない組織の管理者
// ---------------------------------------------------------------------------------------------
const PROJECT_GRID = parseGrid(`
操作                     | manager | editor | commenter | viewer | guest_editor | guest_viewer | org_admin | admin_unmanaged | admin_member_unmanaged | organize | guest_organize | paused | admin_unmanaged_paused
project.read            |    o    |   o    |     o     |   o    |      o       |      o       |     x     |        x        |           o            |    o     |       x        |   o    |           x
project.members.read    |    o    |   o    |     o     |   o    |      x       |      x       |     x     |        x        |           o            |    x     |       x        |   o    |           x
project.items.add       |    o    |   o    |     x     |   x    |      x       |      x       |     x     |        x        |           o            |    o     |       x        |   p    |           x
project.folder.create   |    o    |   o    |     x     |   x    |      x       |      x       |     x     |        x        |           o            |    o     |       x        |   p    |           x
project.folder.rename   |    o    |   o    |     x     |   x    |      x       |      x       |     x     |        x        |           o            |    o     |       x        |   p    |           x
project.folder.move     |    o    |   o    |     x     |   x    |      x       |      x       |     x     |        x        |           o            |    o     |       x        |   p    |           x
project.folder.delete   |    o    |   o    |     x     |   x    |      x       |      x       |     x     |        x        |           o            |    o     |       x        |   p    |           x
project.pins.manage     |    o    |   o    |     x     |   x    |      o       |      x       |     x     |        x        |           o            |    x     |       x        |   p    |           x
project.update          |    o    |   x    |     x     |   x    |      x       |      x       |     x     |        x        |           x            |    o     |       x        |   o    |           x
project.share           |    o    |   x    |     x     |   x    |      x       |      x       |     x     |        x        |           x            |    o     |       x        |   p    |           x
project.widen           |    o    |   x    |     x     |   x    |      x       |      x       |     x     |        x        |           x            |    x     |       x        |   p    |           x
project.narrow          |    o    |   x    |     x     |   x    |      x       |      x       |     x     |        x        |           x            |    x     |       x        |   o    |           x
project.items.remove    |    o    |   x    |     x     |   x    |      x       |      x       |     x     |        x        |           x            |    x     |       x        |   o    |           x
project.delete          |    o    |   x    |     x     |   x    |      x       |      x       |     x     |        x        |           x            |    o     |       x        |   o    |           x
project.manager.appoint |    x    |   x    |     x     |   x    |      x       |      x       |     x     |        o        |           o            |    x     |       x        |   x    |           o
`)

// ---------------------------------------------------------------------------------------------
// 表5: プロジェクトの形ごとの道（SPEC_projects v07 の 5.3 の道の表、成功の条件 24）。言葉は表2と同じ。
//
//   organize_* … 整理だけのプロジェクト（とその中）。n/a＝整理だけのプロジェクトには無い操作（表4の organize が x）。
//                フォルダを変える操作は、今の `folder.manage`（表3）と同じ。
//   shared_*   … 共有のプロジェクト（とその中。止まっている間も）。形を変える操作は人だけ。
// ---------------------------------------------------------------------------------------------
const PROJECT_VIA_GRID = parseGrid(`
操作                     | organize_scope  | organize_api_key | organize_oauth | shared_scope    | shared_api_key | shared_oauth
project.read            | artifacts:read  | allow            | allow          | artifacts:read  | allow          | allow
project.members.read    | n/a             | n/a              | n/a            | artifacts:read  | allow          | allow
project.items.add       | artifacts:write | allow            | allow          | artifacts:write | allow          | allow
project.folder.create   | artifacts:write | allow            | allow          | -               | session        | session
project.folder.rename   | artifacts:write | allow            | allow          | -               | session        | session
project.folder.move     | artifacts:write | allow            | allow          | -               | session        | session
project.folder.delete   | artifacts:write | allow            | allow          | -               | session        | session
project.pins.manage     | n/a             | n/a              | n/a            | -               | session        | session
project.update          | artifacts:write | allow            | allow          | -               | session        | session
project.share           | -               | session          | session        | -               | session        | session
project.widen           | n/a             | n/a              | n/a            | -               | session        | session
project.narrow          | n/a             | n/a              | n/a            | -               | session        | session
project.items.remove    | n/a             | n/a              | n/a            | -               | session        | session
project.delete          | artifacts:write | allow            | allow          | -               | session        | session
project.manager.appoint | n/a             | n/a              | n/a            | -               | session        | session
`)
/** 整理だけのプロジェクトで、今の組織の操作と同じ道になる操作（成功の条件 1・24）。 */
const ORGANIZE_SAME_AS_TODAY: Record<string, string> = {
  'project.read': 'folder.read',
  'project.items.add': 'artifact.create',
  'project.folder.create': 'folder.manage',
  'project.folder.rename': 'folder.manage',
  'project.folder.move': 'folder.manage',
  'project.folder.delete': 'folder.manage',
  'project.update': 'folder.manage',
  'project.delete': 'folder.manage',
}
const PROJECT_ROLE_COLUMNS = ['manager', 'editor', 'commenter', 'viewer'] as const

describe('SPEC_projects 9.1 — project roles: the table, the shared rules and the real decision agree', () => {
  test('every project action has a row, every cell a known mark', () => {
    sameMembers(PROJECT_GRID.rows.keys(), PROJECT_ACTIONS)
    sameMembers(PROJECT_VIA_GRID.rows.keys(), PROJECT_ACTIONS)
    for (const row of PROJECT_GRID.rows.values()) {
      for (const [column, cell] of Object.entries(row))
        expect(column.includes('paused') ? ['o', 'x', 'p'] : ['o', 'x']).toContain(cell)
    }
    const via = ['allow', 'session']
    for (const [action, row] of PROJECT_VIA_GRID.rows) {
      // 整理だけのプロジェクトに無い操作（表4の organize が x）だけが n/a。
      const none = PROJECT_GRID.rows.get(action)?.organize === 'x'
      for (const shape of ['organize', 'shared'] as const) {
        const na = shape === 'organize' && none
        for (const column of ['scope', 'api_key', 'oauth']) {
          const cell = row[`${shape}_${column}`]
          const known =
            column === 'scope' ? ['-', ...API_KEY_SCOPES, ...OAUTH_SCOPES].includes(cell as never) : via.includes(cell)
          expect(`${action} ${shape}_${column}:${na ? cell === 'n/a' : known}`).toBe(
            `${action} ${shape}_${column}:true`,
          )
        }
      }
    }
  })

  const viaWord = (rule: { scope: string | null; apiKey: string; oauth: string } | null) =>
    rule === null
      ? 'n/a n/a n/a'
      : [
          rule.scope ?? '-',
          ...(['apiKey', 'oauth'] as const).map((v) => (rule[v] === 'deny' ? 'session' : rule[v])),
        ].join(' ')
  const gridWord = (row: Record<string, string>, shape: 'organize' | 'shared') =>
    [row[`${shape}_scope`], row[`${shape}_api_key`], row[`${shape}_oauth`]].join(' ')

  test('the shared table (roles.ts) says the same', () => {
    for (const [action, row] of PROJECT_GRID.rows) {
      const rule = PROJECT_ACTION_RULES[action as keyof typeof PROJECT_ACTION_RULES]
      for (const role of PROJECT_ROLE_COLUMNS)
        expect(`${action} ${role}:${canProjectRole(role, action as never)}`).toBe(
          `${action} ${role}:${row[role] === 'o'}`,
        )
      expect(`${action} organize:${rule.organize !== null}`).toBe(`${action} organize:${row.organize === 'o'}`)
      expect(`${action} guest:${rule.guest}`).toBe(
        `${action} guest:${row.guest_editor === 'o' || row.guest_viewer === 'o'}`,
      )
      // 止まっている間にできるか: 止まっていなければ通る人の列で見る（x の列は、止まっていなくても断られる）。
      const pausedCell = row.paused !== 'x' ? row.paused : row.admin_unmanaged_paused
      expect(`${action} paused:${rule.paused}`).toBe(`${action} paused:${pausedCell === 'o'}`)
      const via = PROJECT_VIA_GRID.rows.get(action) as Record<string, string>
      expect(`${action} organize ${viaWord(rule.organize)}`).toBe(`${action} organize ${gridWord(via, 'organize')}`)
      expect(`${action} shared ${viaWord(rule)}`).toBe(`${action} shared ${gridWord(via, 'shared')}`)
    }
  })

  test('success condition 24: on an organize-only project, the via columns equal today’s org rows (folder.manage for the folder changes)', () => {
    // 表5の整理だけの列を、表3（今の組織の操作。手で書いた別の表）の行と突き合わせる。
    for (const [action, today] of Object.entries(ORGANIZE_SAME_AS_TODAY)) {
      const via = PROJECT_VIA_GRID.rows.get(action) as Record<string, string>
      const org = ORG_GRID.rows.get(today) as Record<string, string>
      expect(`${action} ${gridWord(via, 'organize')}`).toBe(
        `${action} ${[org.scope, org.api_key, org.oauth].join(' ')}`,
      )
    }
    // フォルダの形を変える操作は、全部 folder.manage と同じ（抜けが無い）。
    const changes = [
      'project.folder.create',
      'project.folder.rename',
      'project.folder.move',
      'project.folder.delete',
      'project.update',
      'project.delete',
    ]
    for (const action of changes) expect(`${action}:${ORGANIZE_SAME_AS_TODAY[action]}`).toBe(`${action}:folder.manage`)
    // 整理だけでできる操作で、今と同じ行を持たないのは、新しい操作の「メンバーと使う」だけ（人だけ）。
    const organizeActions = [...PROJECT_GRID.rows].filter(([, row]) => row.organize === 'o').map(([action]) => action)
    sameMembers([...Object.keys(ORGANIZE_SAME_AS_TODAY), 'project.share'], organizeActions)
    // 共有のプロジェクトでは、同じ操作が人だけ。読むことと項目を入れることは、どちらの形でも道では断らない。
    for (const action of changes) {
      const via = PROJECT_VIA_GRID.rows.get(action) as Record<string, string>
      expect(`${action} ${gridWord(via, 'shared')}`).toBe(`${action} - session session`)
    }
    for (const action of ['project.read', 'project.items.add']) {
      const via = PROJECT_VIA_GRID.rows.get(action) as Record<string, string>
      expect(gridWord(via, 'shared')).toBe(gridWord(via, 'organize'))
    }
  })

  let db: HarnessDb
  let cast: Cast
  const folders: Record<string, [string, string]> = {}
  beforeAll(async () => {
    db = makeDb()
    cast = await seedCast(db, { now: NOW })
    /** いちばん上のフォルダと、その中のフォルダ。 */
    const tree = async () => {
      const top = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner })
      const inner = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner, parentId: top })
      return [top, inner] as [string, string]
    }
    folders.shared = await tree()
    folders.paused = await tree()
    folders.unmanaged = await tree()
    folders.organize = await tree()
    folders.unmanagedPaused = await tree()
    folders.unmanagedMember = await tree()
    await seedProject(db, { folderId: folders.shared[0], sharedBy: cast.owner, sharedAt: NOW - 100 })
    await seedProject(db, { folderId: folders.paused[0], sharedBy: cast.owner, sharedAt: NOW - 100, pausedAt: NOW - 1 })
    await seedProject(db, { folderId: folders.unmanaged[0], sharedBy: cast.owner, sharedAt: NOW - 100 })
    await seedProject(db, { folderId: folders.unmanagedMember[0], sharedBy: cast.owner, sharedAt: NOW - 100 })
    await seedProject(db, {
      folderId: folders.unmanagedPaused[0],
      sharedBy: cast.owner,
      sharedAt: NOW - 100,
      pausedAt: NOW - 1,
    })
    const members: [string, 'manager' | 'editor' | 'commenter' | 'viewer'][] = [
      [cast.owner, 'manager'],
      [cast.editor, 'editor'],
      [cast.commenter, 'commenter'],
      [cast.viewer, 'viewer'],
      [cast.guestEditor, 'editor'],
      [cast.guestViewer, 'viewer'],
    ]
    for (const [userId, role] of members)
      await seedProjectMember(db, { projectId: folders.shared[0], userId, role, addedBy: cast.owner })
    await seedProjectMember(db, {
      projectId: folders.paused[0],
      userId: cast.owner,
      role: 'manager',
      addedBy: cast.owner,
    })
    // 管理の人が組織から外された（居なくなった）プロジェクト。
    await seedProjectMember(db, {
      projectId: folders.unmanaged[0],
      userId: cast.removed,
      role: 'manager',
      addedBy: cast.owner,
    })
    await seedProjectMember(db, {
      projectId: folders.unmanaged[0],
      userId: cast.viewer,
      role: 'viewer',
      addedBy: cast.owner,
    })
    // 管理の人が居なくなったプロジェクトに、組織の管理者が編集の役割で入っている（v07 の 9.1）。
    await seedProjectMember(db, {
      projectId: folders.unmanagedMember[0],
      userId: cast.removed,
      role: 'manager',
      addedBy: cast.owner,
    })
    await seedProjectMember(db, {
      projectId: folders.unmanagedMember[0],
      userId: cast.admin,
      role: 'editor',
      addedBy: cast.owner,
    })
  })

  const columns = (): Record<string, [string, string]> => ({
    manager: [cast.owner, 'shared'],
    editor: [cast.editor, 'shared'],
    commenter: [cast.commenter, 'shared'],
    viewer: [cast.viewer, 'shared'],
    guest_editor: [cast.guestEditor, 'shared'],
    guest_viewer: [cast.guestViewer, 'shared'],
    org_admin: [cast.admin, 'shared'],
    admin_unmanaged: [cast.admin, 'unmanaged'],
    admin_member_unmanaged: [cast.admin, 'unmanagedMember'],
    organize: [cast.member, 'organize'],
    guest_organize: [cast.guestEditor, 'organize'],
    paused: [cast.owner, 'paused'],
    admin_unmanaged_paused: [cast.admin, 'unmanagedPaused'],
  })

  for (const [action, row] of PROJECT_GRID.rows) {
    test(`${action}: the real decision, on the project and on a folder inside`, async () => {
      for (const [column, [userId, where]] of Object.entries(columns())) {
        for (const folderId of folders[where]) {
          const decision = await authorizeFolder(db, { via: 'session', userId }, folderId, action as never, NOW)
          const got = decision.ok ? 'o' : 'outcome' in decision && decision.outcome === 'project_paused' ? 'p' : 'x'
          expect(`${column}:${got}`).toBe(`${column}:${row[column]}`)
          // 役割が無い人には、無いフォルダと同じ 404（管理者・ゲストも）。役割がある人は 403。
          if (!decision.ok && decision.outcome === 'deny' && ['org_admin', 'guest_organize'].includes(column))
            expect(`${column}:${decision.status}`).toBe(`${column}:404`)
        }
      }
    })
  }

  // 表5を、本物の判定で確かめる。役割は足りている人の鍵・許可で（共有と止まっているプロジェクトは管理の人、整理だけは
  // 組織のメンバー）。人（セッション）なら通る操作だけを見る（p は、道を通った後に 409 project_paused）。
  for (const via of ['api_key', 'oauth'] as const) {
    const allScopes = via === 'api_key' ? API_KEY_SCOPES : OAUTH_SCOPES
    const makePerson = async (userId: string, scopes: readonly string[]): Promise<Principal> => {
      const credentialId =
        via === 'api_key'
          ? await seedApiKey(db, { userId, scopes: scopes as never, createdAt: NOW - 1000 })
          : await seedOAuthGrant(db, { userId, scopes: scopes as never, createdAt: NOW - 1000 })
      return (
        via === 'api_key'
          ? { via, userId, credentialId, scopes }
          : { via, userId, credentialId, scopes, clientId: 'client-1' }
      ) as Principal
    }
    const shapes = [
      ['organize', 'organize', 'organize'],
      ['shared', 'manager', 'shared'],
      ['paused', 'paused', 'shared'],
    ] as const

    for (const [where, column, shape] of shapes) {
      test(`${via} on ${where === 'organize' ? 'an organize-only' : `a ${where}`} project: the ${shape} columns of the via table`, async () => {
        const userId = columns()[column][0]
        const full = await makePerson(userId, allScopes)
        for (const [action, row] of PROJECT_GRID.rows) {
          const session = row[column]
          if (session === 'x') continue
          const word = PROJECT_VIA_GRID.rows.get(action)?.[`${shape}_${via}`]
          const scope = PROJECT_VIA_GRID.rows.get(action)?.[`${shape}_scope`] as string
          for (const folderId of folders[where]) {
            const decision = await authorizeFolder(db, full, folderId, action as never, NOW)
            const got = decision.ok
              ? 'o'
              : decision.outcome === 'project_paused'
                ? 'p'
                : `${decision.status}:${'reason' in decision ? decision.reason : ''}`
            const want = word === 'allow' ? session : '403:session_required'
            expect(`${via} ${where} ${action}:${got}`).toBe(`${via} ${where} ${action}:${want}`)
            if (word !== 'allow' || scope === '-') continue
            // 要る言葉を抜くと、断る（403 scope_missing）。
            const without = await makePerson(
              userId,
              allScopes.filter((s) => s !== scope),
            )
            expect(await authorizeFolder(db, without, folderId, action as never, NOW)).toMatchObject({
              ok: false,
              status: 403,
              reason: 'scope_missing',
              scope,
            })
          }
        }
      })
    }
  }
})
