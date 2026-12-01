import { describe, expect, test } from 'bun:test'
import { ARTIFACT_ACTIONS, ORG_ACTIONS } from '@app/shared'
import {
  type AccessFactRows,
  type LinkFacts,
  type Principal,
  buildFacts,
  decideAccount,
  decideArtifact,
  decideLink,
  decideOrg,
  decideOwnershipTransfer,
  effectiveRole,
} from './access'
import { denyResponse } from './index'

// 権限の判定（純粋な関数）のテスト。データベースは使わない。材料を手で作って渡す。
//
// 最初の describe は、Glance の lib/glance.test.ts の checkAccess の7本を、役割の作りに書き直したもの
// （止め置きの台帳（T1-3））。変わった前提: 公開範囲の段階（private／members／team）は、共有（利用者あて・
// 組織の全員あて）になった。断り方は、SPEC 6.1 の「権限の無いものの存在を漏らさない」に合わせて、
// 役割が無い人は 403 ではなく 404、ごみ箱（元の archived）は 410 ではなく 404 になった。

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

const session = (userId: string): Principal => ({ via: 'session', userId })
const ORG = 'org-1'
const DOC = 'doc-1'

/** 材料の土台: 組織1つ、文書1つ（持ち主 u1）、u1〜u4 と管理者 u3 がメンバー。 */
function world(extra: AccessFactRows = {}, over: { deletedAt?: number | null; external?: boolean } = {}) {
  return buildFacts({
    users: [
      ...['u1', 'u2', 'u3', 'u4'].map((id) => ({ id, isActive: true })),
      { id: 'gone', isActive: false },
      ...(extra.users ?? []),
    ],
    orgs: [{ id: ORG, externalSharingEnabled: over.external ?? true }, ...(extra.orgs ?? [])],
    artifacts: [
      {
        id: DOC,
        orgId: ORG,
        ownerId: 'u1',
        kind: 'doc',
        deletedAt: over.deletedAt ?? null,
        metaRev: 0,
        currentVersion: 1,
      },
      ...(extra.artifacts ?? []),
    ],
    memberships: [
      { orgId: ORG, userId: 'u1', role: 'member', removedAt: null },
      { orgId: ORG, userId: 'u2', role: 'member', removedAt: null },
      { orgId: ORG, userId: 'u3', role: 'admin', removedAt: null },
      { orgId: ORG, userId: 'gone', role: 'member', removedAt: null },
      ...(extra.memberships ?? []),
    ],
    shares: extra.shares ?? [],
    credentials: extra.credentials ?? [],
  })
}

const share = (o: Partial<AccessFactRows['shares'] extends readonly (infer S)[] | undefined ? S : never>) => ({
  artifactId: DOC,
  subjectType: 'user',
  subjectId: 'u2',
  role: 'viewer',
  pinnedVersion: null,
  expiresAt: null,
  revokedAt: null,
  ...o,
})
const orgShare = (role: string) => share({ subjectType: 'org', subjectId: ORG, role })

const read = (facts: ReturnType<typeof world>, who: Principal) => decideArtifact(facts, who, DOC, 'artifact.read', NOW)

describe('decideArtifact — the tiers of the original checkAccess, as roles (restored from the set-aside checkAccess specs)', () => {
  test('shared with the whole org (was "team"): any member reads; someone we do not know → 401', () => {
    const facts = world({ shares: [orgShare('viewer')] })
    expect(read(facts, session('u2'))).toMatchObject({ ok: true, role: 'viewer' })
    expect(read(facts, session('nobody'))).toMatchObject({ ok: false, status: 401, reason: 'unauthorized' })
  })

  test('not shared (was "private"): the owner reads; another member gets 404, not 403; unknown → 401', () => {
    const facts = world()
    expect(read(facts, session('u1'))).toMatchObject({ ok: true, role: 'owner' })
    // 元は 403。役割が無い人に 403 を返すと、文書があることが分かるので、無い文書と同じ 404。
    expect(read(facts, session('u2'))).toMatchObject({ ok: false, status: 404, reason: 'not_found', detail: 'no_role' })
    expect(read(facts, session('nobody'))).toMatchObject({ ok: false, status: 401 })
  })

  test('shared with the org (was "members"): a member reads; a non-member does not', () => {
    const facts = world({ shares: [orgShare('viewer')] })
    expect(read(facts, session('u2')).ok).toBe(true)
    // u4 は、利用者ではあるが、この組織のメンバーではない。
    expect(read(facts, session('u4'))).toMatchObject({ ok: false, status: 404, detail: 'not_member' })
  })

  test('in the trash (was "archived"): nobody reads, the org admin included', () => {
    const facts = world({ shares: [orgShare('editor')] }, { deletedAt: NOW - 1 })
    // 元は 410。ごみ箱に入ったことも、持ち主のほかには見せない（404）。
    expect(read(facts, session('u1'))).toMatchObject({ ok: false, status: 404, detail: 'trashed' })
    expect(read(facts, session('u3'))).toMatchObject({ ok: false, status: 404, detail: 'trashed' })
  })

  // 「管理者は、消せるが、開けない」の読む側。組織の役割は、読む力にならない。
  test('the org admin gets NO bypass — judged by shares like any member', () => {
    expect(read(world(), session('u3'))).toMatchObject({ ok: false, status: 404, detail: 'no_role' })
    expect(read(world({ shares: [share({ subjectId: 'u2' })] }), session('u3'))).toMatchObject({
      ok: false,
      status: 404,
    })
    expect(read(world({ shares: [orgShare('viewer')] }), session('u3'))).toMatchObject({ ok: true, role: 'viewer' })
    expect(read(world({ shares: [share({ subjectId: 'u3' })] }), session('u3'))).toMatchObject({
      ok: true,
      role: 'viewer',
    })
    // 管理者にできるのは、中身が画面に出ない修復だけ。
    for (const action of ARTIFACT_ACTIONS) {
      const decision = decideArtifact(world(), session('u3'), DOC, action, NOW)
      expect(`${action}:${decision.ok}`).toBe(`${action}:${action === 'admin.room_repair'}`)
    }
  })

  test('a share with the person grants its role, whatever else is shared', () => {
    expect(read(world({ shares: [share({ role: 'viewer' })] }), session('u2'))).toMatchObject({
      ok: true,
      role: 'viewer',
    })
    expect(read(world({ shares: [share({ role: 'editor' }), orgShare('viewer')] }), session('u2'))).toMatchObject({
      ok: true,
      role: 'editor',
    })
  })

  test('a share with the person is still blocked in the trash', () => {
    const facts = world({ shares: [share({ role: 'editor' })] }, { deletedAt: NOW - 1 })
    expect(read(facts, session('u2'))).toMatchObject({ ok: false, status: 404, detail: 'trashed' })
  })
})

describe('decideArtifact — after expiry, revocation, leaving the org, the trash: nothing', () => {
  const everything = (facts: ReturnType<typeof world>, userId: string) =>
    ARTIFACT_ACTIONS.map((action) => decideArtifact(facts, session(userId), DOC, action, NOW))

  test('an expired share grants nothing; one millisecond before the limit it still does', () => {
    expect(read(world({ shares: [share({ role: 'editor', expiresAt: NOW + 1 })] }), session('u2'))).toMatchObject({
      ok: true,
      role: 'editor',
      expiresAt: NOW + 1,
    })
    for (const expiresAt of [NOW, NOW - 1, NOW - HOUR]) {
      const facts = world({ shares: [share({ role: 'editor', expiresAt })] })
      for (const decision of everything(facts, 'u2')) expect(decision).toMatchObject({ ok: false, status: 404 })
    }
  })

  test('a share whose limit is not a number counts as expired (a field we cannot read is not "no limit")', () => {
    for (const expiresAt of ['never', '2999-01-01', '', Number.NaN, {}, true]) {
      const facts = world({ shares: [share({ role: 'editor', expiresAt: expiresAt as never })] })
      for (const decision of everything(facts, 'u2')) expect(decision).toMatchObject({ ok: false, status: 404 })
    }
  })

  test('a revoked share grants nothing', () => {
    const facts = world({ shares: [share({ role: 'editor', revokedAt: NOW - 1 })] })
    for (const decision of everything(facts, 'u2')) expect(decision).toMatchObject({ ok: false, status: 404 })
  })

  test('a removed member can do nothing — with a direct share, with an org share, even as the owner', () => {
    const removed = (userId: string) => [{ orgId: ORG, userId, role: 'member', removedAt: NOW - 1 }]
    const withShare = buildFacts({
      users: [{ id: 'u2', isActive: true }],
      orgs: [{ id: ORG, externalSharingEnabled: true }],
      artifacts: [{ id: DOC, orgId: ORG, ownerId: 'u1', kind: 'doc', deletedAt: null, metaRev: 0, currentVersion: 0 }],
      memberships: removed('u2'),
      shares: [share({ role: 'editor' }), orgShare('editor')],
    })
    for (const decision of everything(withShare, 'u2')) {
      expect(decision).toMatchObject({ ok: false, status: 404, detail: 'not_member' })
    }
    const formerOwner = buildFacts({
      users: [{ id: 'u1', isActive: true }],
      orgs: [{ id: ORG, externalSharingEnabled: true }],
      artifacts: [{ id: DOC, orgId: ORG, ownerId: 'u1', kind: 'doc', deletedAt: null, metaRev: 0, currentVersion: 0 }],
      memberships: removed('u1'),
    })
    for (const decision of everything(formerOwner, 'u1')) {
      expect(decision).toMatchObject({ ok: false, status: 404, detail: 'not_member' })
    }
  })

  test('a deactivated user can do nothing (403, the same for every artifact — it says nothing about this one)', () => {
    const facts = world({ shares: [share({ subjectId: 'gone', role: 'editor' })] })
    for (const decision of everything(facts, 'gone')) {
      expect(decision).toMatchObject({ ok: false, status: 403, reason: 'user_inactive' })
    }
    expect(decideArtifact(facts, session('gone'), 'no-such-doc', 'artifact.read', NOW)).toMatchObject({
      status: 403,
      reason: 'user_inactive',
    })
  })

  test('in the trash only the owner acts, and only to restore or purge', () => {
    const facts = world({ shares: [share({ role: 'editor' })] }, { deletedAt: NOW - 1 })
    const allowed = ARTIFACT_ACTIONS.filter((action) => decideArtifact(facts, session('u1'), DOC, action, NOW).ok)
    expect(allowed.sort()).toEqual(['artifact.purge', 'artifact.restore'])
    for (const decision of everything(facts, 'u2')) expect(decision).toMatchObject({ ok: false, status: 404 })
  })
})

describe('decideArtifact — an editor cannot change the title, the folder or the sharing', () => {
  const facts = world({ shares: [share({ role: 'editor' })] })
  for (const action of [
    'meta.rename',
    'meta.move',
    'share.view',
    'share.narrow',
    'share.widen',
    'artifact.trash',
  ] as const) {
    test(action, () => {
      expect(decideArtifact(facts, session('u2'), DOC, action, NOW)).toMatchObject({
        ok: false,
        status: 403,
        reason: 'role_insufficient',
        role: 'editor',
      })
      expect(decideArtifact(facts, session('u1'), DOC, action, NOW).ok).toBe(true)
    })
  }

  test('an editor does edit the body, take versions and restore them', () => {
    for (const action of ['content.edit', 'version.create', 'version.restore', 'events.read'] as const) {
      expect(decideArtifact(facts, session('u2'), DOC, action, NOW).ok).toBe(true)
    }
  })

  test('a commenter writes comments but not one byte of the body', () => {
    const commenter = world({ shares: [share({ role: 'commenter' })] })
    expect(decideArtifact(commenter, session('u2'), DOC, 'comment.write', NOW).ok).toBe(true)
    expect(decideArtifact(commenter, session('u2'), DOC, 'content.edit', NOW)).toMatchObject({ ok: false, status: 403 })
  })
})

describe('effectiveRole — the strongest live share, and until when it holds', () => {
  const artifact = { id: DOC, orgId: ORG, ownerId: 'u1', kind: 'doc', deletedAt: null, metaRev: 0, currentVersion: 0 }
  const roleOf = (shares: ReturnType<typeof share>[], userId = 'u2') =>
    effectiveRole(world({ shares }), artifact, userId, NOW)

  test('the stronger of a direct share and an org share wins, in either order', () => {
    expect(roleOf([share({ role: 'viewer' }), orgShare('editor')]).role).toBe('editor')
    expect(roleOf([orgShare('commenter'), share({ role: 'viewer' })]).role).toBe('commenter')
  })

  test('expiresAt is the limit of the strongest role; a share without a limit gives null', () => {
    expect(roleOf([share({ role: 'editor', expiresAt: NOW + HOUR }), orgShare('viewer')])).toMatchObject({
      role: 'editor',
      expiresAt: NOW + HOUR,
    })
    expect(roleOf([share({ role: 'editor', expiresAt: NOW + HOUR }), orgShare('editor')])).toMatchObject({
      role: 'editor',
      expiresAt: null,
    })
    expect(
      roleOf([
        share({ role: 'editor', expiresAt: NOW + HOUR }),
        share({ subjectType: 'org', subjectId: ORG, role: 'editor', expiresAt: NOW + 2 * HOUR }),
      ]),
    ).toMatchObject({ role: 'editor', expiresAt: NOW + 2 * HOUR })
    expect(roleOf([], 'u1')).toMatchObject({ role: 'owner', expiresAt: null })
  })

  test('shares that must not count: another artifact’s, another person’s, another org’s, a link, a pinned version, unknown words', () => {
    const none = [
      share({ artifactId: 'other-doc', role: 'editor' }),
      share({ subjectId: 'u3', role: 'editor' }),
      share({ subjectType: 'org', subjectId: 'other-org', role: 'editor' }),
      share({ subjectType: 'link', subjectId: null, role: 'viewer' }),
      share({ role: 'editor', pinnedVersion: 1 }),
      share({ role: 'owner' }),
      share({ subjectType: 'group', subjectId: 'u2', role: 'editor' }),
      share({ subjectType: 'email', subjectId: 'u2', role: 'editor' }),
    ]
    expect(roleOf(none).role).toBeNull()
  })

  test('a membership word we do not know is not a membership', () => {
    const facts = world({
      memberships: [{ orgId: ORG, userId: 'u4', role: 'superadmin', removedAt: null }],
      shares: [share({ subjectId: 'u4', role: 'editor' }), orgShare('editor')],
    })
    expect(effectiveRole(facts, artifact, 'u4', NOW)).toMatchObject({ role: null, orgRole: null })
  })
})

describe('guest (a person from outside the org) — SPEC 9.1', () => {
  const artifact = { id: DOC, orgId: ORG, ownerId: 'u1', kind: 'doc', deletedAt: null, metaRev: 0, currentVersion: 0 }
  const guest = (shares: ReturnType<typeof share>[], over: { external?: boolean; removedAt?: number | null } = {}) =>
    world(
      { memberships: [{ orgId: ORG, userId: 'u4', role: 'guest', removedAt: over.removedAt ?? null }], shares },
      { external: over.external },
    )
  const everything = (facts: ReturnType<typeof world>, userId = 'u4') =>
    ARTIFACT_ACTIONS.map((action) => [action, decideArtifact(facts, session(userId), DOC, action, NOW)] as const)

  test('a share with the guest gives its role', () => {
    for (const role of ['viewer', 'commenter', 'editor'] as const) {
      const facts = guest([share({ subjectId: 'u4', role })])
      expect(effectiveRole(facts, artifact, 'u4', NOW)).toEqual({ role, orgRole: 'guest', expiresAt: null })
      expect(read(facts, session('u4'))).toMatchObject({ ok: true, role, orgRole: 'guest' })
    }
    expect(
      decideArtifact(guest([share({ subjectId: 'u4', role: 'editor' })]), session('u4'), DOC, 'content.edit', NOW).ok,
    ).toBe(true)
  })

  test('a share with the whole org does not reach a guest — alone, or next to a weaker direct share', () => {
    expect(effectiveRole(guest([orgShare('editor')]), artifact, 'u4', NOW)).toMatchObject({
      role: null,
      orgRole: 'guest',
    })
    for (const [, decision] of everything(guest([orgShare('editor')]))) {
      expect(decision).toMatchObject({ ok: false, status: 404, detail: 'no_role' })
    }
    // その人あての閲覧と、組織の全員あての編集: ゲストは閲覧のまま。メンバーなら編集になる。
    const both = [
      share({ subjectId: 'u4', role: 'viewer' }),
      share({ subjectId: 'u2', role: 'viewer' }),
      orgShare('editor'),
    ]
    expect(effectiveRole(guest(both), artifact, 'u4', NOW).role).toBe('viewer')
    expect(effectiveRole(guest(both), artifact, 'u2', NOW).role).toBe('editor')
    expect(decideArtifact(guest(both), session('u4'), DOC, 'content.edit', NOW)).toMatchObject({
      ok: false,
      status: 403,
    })
  })

  test('a guest is never the owner, and never passes for an org admin', () => {
    const owned = buildFacts({
      users: [{ id: 'u4', isActive: true }],
      orgs: [{ id: ORG, externalSharingEnabled: true }],
      artifacts: [{ ...artifact, ownerId: 'u4' }],
      memberships: [{ orgId: ORG, userId: 'u4', role: 'guest', removedAt: null }],
    })
    for (const [, decision] of everything(owned)) expect(decision).toMatchObject({ ok: false, status: 404 })
    expect(
      decideArtifact(guest([share({ subjectId: 'u4', role: 'editor' })]), session('u4'), DOC, 'admin.room_repair', NOW),
    ).toMatchObject({
      ok: false,
      status: 403,
      reason: 'role_insufficient',
    })
  })

  test('while external sharing is off a guest can do nothing; the answer is that of a missing artifact; on again resumes', () => {
    const shares = [share({ subjectId: 'u4', role: 'editor' }), share({ subjectId: 'u2', role: 'editor' })]
    const off = guest(shares, { external: false })
    for (const [action, decision] of everything(off)) {
      expect(decision).toMatchObject({
        ok: false,
        status: 404,
        detail: 'external_sharing_off',
        role: null,
        orgRole: null,
      })
      const missing = decideArtifact(off, session('u4'), 'no-such-doc', action, NOW)
      if (!decision.ok && !missing.ok) expect(denyResponse(decision)).toEqual(denyResponse(missing))
    }
    // メンバーは止まらない。オンに戻すと、ゲストも同じ役割で再開する。
    expect(read(off, session('u2'))).toMatchObject({ ok: true, role: 'editor' })
    expect(read(guest(shares, { external: true }), session('u4'))).toMatchObject({ ok: true, role: 'editor' })
  })

  test('a removed guest, an expired or revoked share: nothing', () => {
    for (const facts of [
      guest([share({ subjectId: 'u4', role: 'editor' })], { removedAt: NOW - 1 }),
      guest([share({ subjectId: 'u4', role: 'editor', expiresAt: NOW })]),
      guest([share({ subjectId: 'u4', role: 'editor', revokedAt: NOW - 1 })]),
      guest([share({ subjectId: 'u4', role: 'editor', pinnedVersion: 1 })]),
    ]) {
      for (const [, decision] of everything(facts)) expect(decision).toMatchObject({ ok: false, status: 404 })
    }
  })

  test('a guest can do nothing to the org itself: no creating, no folders, no member list', () => {
    const facts = guest([share({ subjectId: 'u4', role: 'editor' })])
    for (const action of ORG_ACTIONS) {
      expect(decideOrg(facts, session('u4'), ORG, action, NOW)).toMatchObject({
        ok: false,
        status: 403,
        reason: 'role_insufficient',
        orgRole: 'guest',
      })
      expect(decideOrg(guest([], { external: false }), session('u4'), ORG, action, NOW)).toMatchObject({
        ok: false,
        status: 404,
        detail: 'external_sharing_off',
      })
    }
  })

  test('a guest without any share learns nothing: every action answers like a missing artifact', () => {
    const facts = guest([share({ subjectId: 'u2', role: 'editor' }), orgShare('viewer')])
    for (const [action, decision] of everything(facts)) {
      const missing = decideArtifact(facts, session('u4'), 'no-such-doc', action, NOW)
      expect(decision.ok || missing.ok).toBe(false)
      if (!decision.ok && !missing.ok) expect(denyResponse(decision)).toEqual(denyResponse(missing))
    }
  })
})

describe('decideArtifact — the existence of an artifact does not leak', () => {
  const facts = world({
    shares: [share({ subjectId: 'u3', role: 'viewer', revokedAt: NOW - 1 })],
    credentials: [
      {
        id: 'k',
        kind: 'api_key',
        userId: 'u2',
        scopes: ['artifacts:read'],
        expiresAt: NOW + HOUR,
        revokedAt: null,
        orgId: null,
        clientId: null,
      },
    ],
  })
  const who: Principal[] = [
    session('u2'),
    session('u3'),
    session('u4'),
    { via: 'api_key', userId: 'u2', credentialId: 'k', scopes: ['artifacts:read'] },
  ]

  test('for a person without a role, an existing artifact answers exactly like a missing one — every action, every route', () => {
    const exceptions: string[] = []
    for (const principal of who) {
      for (const action of ARTIFACT_ACTIONS) {
        const existing = decideArtifact(facts, principal, DOC, action, NOW)
        const missing = decideArtifact(facts, principal, 'no-such-doc', action, NOW)
        if (existing.ok) {
          exceptions.push(`${principal.userId} ${action}`)
          continue
        }
        expect(existing.ok).toBe(false)
        expect(missing.ok).toBe(false)
        if (existing.ok || missing.ok) continue
        // 外に出る答え（状態コードと本文）が、1字も違わない。
        expect(denyResponse(existing)).toEqual(denyResponse(missing))
        expect(denyResponse(existing)).toEqual({
          status: 404,
          body: { error: 'not_found', message: 'There is nothing at this address.' },
        })
        // 役割などの手がかりも、答えに入れない。
        expect(existing).toMatchObject({ role: null, orgRole: null, expiresAt: null })
      }
    }
    // ただ1つの例外: その組織の管理者の「部屋の修復」（SPEC 9.1。中身は出ない）。通るので、あると分かる。
    // ほかの組織の管理者には、効かない（下のテスト）。
    expect(exceptions).toEqual(['u3 admin.room_repair'])
  })

  test('an admin of another org learns nothing, not even through the room repair', () => {
    const other = world({
      orgs: [{ id: 'other-org', externalSharingEnabled: true }],
      memberships: [{ orgId: 'other-org', userId: 'u4', role: 'owner', removedAt: null }],
    })
    for (const action of ARTIFACT_ACTIONS) {
      const existing = decideArtifact(other, session('u4'), DOC, action, NOW)
      const missing = decideArtifact(other, session('u4'), 'no-such-doc', action, NOW)
      expect(existing.ok || missing.ok).toBe(false)
      if (!existing.ok && !missing.ok) expect(denyResponse(existing)).toEqual(denyResponse(missing))
    }
  })

  test('403 is only for a person who already has a role', () => {
    const editor = world({ shares: [share({ role: 'editor' })] })
    const decision = decideArtifact(editor, session('u2'), DOC, 'meta.rename', NOW)
    expect(decision).toMatchObject({ ok: false, status: 403, reason: 'role_insufficient', role: 'editor' })
    if (!decision.ok) expect(denyResponse(decision).body.error).toBe('role_insufficient')
  })
})

describe('decideArtifact — API keys and OAuth grants are checked field by field', () => {
  const key = (o: Record<string, unknown> = {}) => ({
    id: 'k',
    kind: 'api_key' as const,
    userId: 'u1',
    scopes: ['artifacts:read', 'artifacts:write'] as unknown,
    expiresAt: (NOW + HOUR) as unknown,
    revokedAt: null as unknown,
    orgId: null,
    clientId: null,
    ...o,
  })
  const asKey: Principal = {
    via: 'api_key',
    userId: 'u1',
    credentialId: 'k',
    scopes: ['artifacts:read', 'artifacts:write'],
  }
  const ask = (credential: ReturnType<typeof key> | null, principal: Principal = asKey) =>
    decideArtifact(world({ credentials: credential ? [credential] : [] }), principal, DOC, 'artifact.read', NOW)

  test('a live key of the owner reads', () => {
    expect(ask(key())).toMatchObject({ ok: true, role: 'owner' })
  })

  test.each([
    ['no such key', null, 'credential_unknown'],
    ['revoked', key({ revokedAt: NOW - 1 }), 'credential_revoked'],
    ['expired', key({ expiresAt: NOW }), 'credential_expired'],
    ['another person’s key', key({ userId: 'u2' }), 'credential_mismatch'],
    ['an OAuth grant presented as a key', key({ kind: 'oauth' }), 'credential_mismatch'],
    ['no expiry (expiry is required)', key({ expiresAt: null }), 'credential_unreadable'],
    ['expiry is not a number', key({ expiresAt: '2999-01-01' }), 'credential_unreadable'],
    ['revocation time is not a number', key({ revokedAt: 'yes' }), 'credential_unreadable'],
    ['scopes are not a list', key({ scopes: 'artifacts:read' }), 'credential_unreadable'],
    ['scopes could not be read', key({ scopes: null }), 'credential_unreadable'],
    ['an unknown scope word', key({ scopes: ['artifacts:read', 'admin'] }), 'credential_unreadable'],
    ['a word a key cannot hold', key({ scopes: ['offline_access'] }), 'credential_unreadable'],
  ] as const)('%s → 401', (_label, credential, detail) => {
    expect(ask(credential)).toMatchObject({ ok: false, status: 401, reason: 'unauthorized', detail })
  })

  test('an OAuth grant: the client must match, and a grant bound to an org works only there', () => {
    const grant = (o: Record<string, unknown> = {}) =>
      key({ kind: 'oauth', clientId: 'c1', scopes: ['artifacts:read'], ...o })
    const agent: Principal = {
      via: 'oauth',
      userId: 'u1',
      credentialId: 'k',
      clientId: 'c1',
      scopes: ['artifacts:read'],
    }
    expect(ask(grant(), agent)).toMatchObject({ ok: true, role: 'owner' })
    expect(ask(grant({ clientId: 'c2' }), agent)).toMatchObject({
      ok: false,
      status: 401,
      detail: 'credential_mismatch',
    })
    expect(ask(grant({ orgId: ORG }), agent)).toMatchObject({ ok: true })
    expect(ask(grant({ orgId: 'other-org' }), agent)).toMatchObject({
      ok: false,
      status: 404,
      detail: 'grant_other_org',
    })
    expect(ask(grant({ scopes: ['artifacts:delete'] }), agent)).toMatchObject({
      status: 401,
      detail: 'credential_unreadable',
    })
    // エージェントからは消せない。範囲に何を持っていても。
    expect(decideArtifact(world({ credentials: [grant()] }), agent, DOC, 'artifact.trash', NOW)).toMatchObject({
      ok: false,
      status: 403,
      reason: 'agent_not_allowed',
    })
  })

  test('a credential of a deactivated user does nothing', () => {
    const facts = world({ credentials: [key({ userId: 'gone' })] })
    const principal: Principal = { via: 'api_key', userId: 'gone', credentialId: 'k', scopes: ['artifacts:read'] }
    expect(decideArtifact(facts, principal, DOC, 'artifact.read', NOW)).toMatchObject({
      status: 403,
      reason: 'user_inactive',
    })
    expect(decideAccount(facts, principal, 'account.read', NOW)).toMatchObject({ status: 403, reason: 'user_inactive' })
  })
})

describe('decideOrg — the administrator’s powers stop at the settings', () => {
  test('an admin manages members, the external-sharing switch and the audit log; a member does not', () => {
    const facts = world()
    for (const action of ['org.members.manage', 'org.settings.manage', 'org.audit.read'] as const) {
      expect(decideOrg(facts, session('u3'), ORG, action, NOW)).toMatchObject({ ok: true, orgRole: 'admin' })
      expect(decideOrg(facts, session('u2'), ORG, action, NOW)).toMatchObject({ ok: false, status: 403 })
    }
  })

  // SPEC 9.1: 管理者が、共有されていない文書に届く道は、人を外す・ゲストに替えるときの「持ち主を移す」だけ。
  // 判定の操作は、組織に対するもの。文書の中身を読む力には、ならない。
  test('holding the right to move ownership does not let the admin read: every artifact action on an unshared artifact is still refused', () => {
    const facts = world()
    expect(decideOrg(facts, session('u3'), ORG, 'org.artifacts.reassign', NOW)).toMatchObject({
      ok: true,
      orgRole: 'admin',
    })
    for (const action of ARTIFACT_ACTIONS) {
      const decision = decideArtifact(facts, session('u3'), DOC, action, NOW)
      expect(`${action}:${decision.ok}`).toBe(`${action}:${action === 'admin.room_repair'}`)
    }
  })

  test('an org that does not exist, or that the person is not in: 404', () => {
    expect(decideOrg(world(), session('u3'), 'no-such-org', 'org.read', NOW)).toMatchObject({
      status: 404,
      detail: 'org_missing',
    })
    expect(decideOrg(world(), session('u4'), ORG, 'org.read', NOW)).toMatchObject({ status: 404, detail: 'not_member' })
  })
})

describe('decideOwnershipTransfer — who may move a person’s artifacts, and to whom (SPEC 9.1)', () => {
  // 組織 ORG: u1・u2 は member、u3 は admin。u4 は、この組織に居ない。gone は無効な member。
  const more = (rows: AccessFactRows = {}) =>
    world({
      users: [
        { id: 'guest', isActive: true },
        { id: 'left', isActive: true },
        { id: 'boss', isActive: true },
        ...(rows.users ?? []),
      ],
      orgs: [{ id: 'other-org', externalSharingEnabled: true }],
      memberships: [
        { orgId: ORG, userId: 'guest', role: 'guest', removedAt: null },
        { orgId: ORG, userId: 'left', role: 'member', removedAt: NOW - 1 },
        { orgId: ORG, userId: 'boss', role: 'owner', removedAt: null },
        { orgId: 'other-org', userId: 'u4', role: 'owner', removedAt: null },
        ...(rows.memberships ?? []),
      ],
      credentials: rows.credentials ?? [],
    })
  const ask = (principal: Principal, toUserId: string | null, fromUserId = 'u1', facts = more()) =>
    decideOwnershipTransfer(facts, principal, ORG, { fromUserId, toUserId }, NOW)

  test('an admin or the owner of the org may; the answer carries their org role', () => {
    expect(ask(session('u3'), 'u2')).toEqual({ ok: true, orgRole: 'admin' })
    expect(ask(session('boss'), 'u2')).toEqual({ ok: true, orgRole: 'owner' })
    // 持ち物が無いはず、という呼び方（移す先なし）: してよい人かどうかだけ。
    expect(ask(session('u3'), null)).toEqual({ ok: true, orgRole: 'admin' })
  })

  test('a member, a guest, a removed or deactivated person, an admin of another org, an unknown person: refused', () => {
    for (const [who, status, detail] of [
      ['u2', 403, 'role_insufficient'],
      ['guest', 403, 'role_insufficient'],
      ['left', 404, 'not_member'],
      ['gone', 403, 'user_inactive'],
      ['u4', 404, 'not_member'],
      ['nobody', 401, 'user_unknown'],
    ] as const) {
      const result = ask(session(who), 'u2')
      expect([who, result]).toEqual([
        who,
        { ok: false, kind: 'access', decision: expect.objectContaining({ status, detail }) },
      ])
      // 移す先を言わなくても、同じ。
      expect(ask(session(who), null)).toMatchObject({ ok: false, kind: 'access' })
    }
    // その組織が無い。
    expect(
      decideOwnershipTransfer(more(), session('u3'), 'no-such-org', { fromUserId: 'u1', toUserId: 'u2' }, NOW),
    ).toMatchObject({ ok: false, kind: 'access', decision: { status: 404 } })
  })

  test('only a person: an API key or an OAuth grant of the admin cannot, whatever its scopes', () => {
    const key = {
      id: 'k',
      kind: 'api_key' as const,
      userId: 'u3',
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write', 'artifacts:delete'],
      expiresAt: NOW + HOUR,
      revokedAt: null,
      orgId: null,
      clientId: null,
    }
    const grant = {
      id: 'g',
      kind: 'oauth' as const,
      userId: 'u3',
      scopes: ['artifacts:read', 'artifacts:write', 'sharing:write'],
      expiresAt: NOW + HOUR,
      revokedAt: null,
      orgId: null,
      clientId: 'c1',
    }
    const facts = more({ credentials: [key, grant] })
    for (const principal of [
      { via: 'api_key', userId: 'u3', credentialId: 'k', scopes: key.scopes },
      { via: 'oauth', userId: 'u3', credentialId: 'g', clientId: 'c1', scopes: grant.scopes },
    ] as Principal[]) {
      expect(ask(principal, 'u2', 'u1', facts)).toMatchObject({
        ok: false,
        kind: 'access',
        decision: { status: 403, reason: 'session_required' },
      })
    }
  })

  test('the recipient must be a live, non-guest member of this org', () => {
    for (const to of ['guest', 'left', 'gone', 'u4', 'nobody']) {
      expect([to, ask(session('u3'), to)]).toEqual([
        to,
        { ok: false, kind: 'invalid', problem: 'recipient_not_eligible' },
      ])
    }
    for (const to of ['u2', 'boss']) expect(ask(session('u3'), to).ok).toBe(true)
  })

  test('the admin may choose themself as the recipient (the audit log shows who did it)', () => {
    expect(ask(session('u3'), 'u3')).toEqual({ ok: true, orgRole: 'admin' })
  })

  test('from and to must differ; the person the artifacts come from may be anyone (a removed person, a guest)', () => {
    expect(ask(session('u3'), 'u1', 'u1')).toEqual({ ok: false, kind: 'invalid', problem: 'same_person' })
    expect(ask(session('u3'), 'u3', 'u3')).toEqual({ ok: false, kind: 'invalid', problem: 'same_person' })
    for (const from of ['left', 'guest', 'gone', 'u4'])
      expect([from, ask(session('u3'), 'u2', from).ok]).toEqual([from, true])
  })
})

describe('decideLink — public link only', () => {
  const link = (o: Partial<LinkFacts> = {}): LinkFacts => ({
    shareId: 's1',
    subjectType: 'link',
    role: 'viewer',
    pinnedVersion: null,
    expiresAt: null,
    revokedAt: null,
    artifactId: DOC,
    artifactDeletedAt: null,
    currentVersion: 3,
    externalSharingEnabled: true,
    versionExists: true,
    ...o,
  })

  test('a "latest" link shows the newest saved version; a pinned link shows its version, even after later edits', () => {
    expect(decideLink(link(), NOW)).toEqual({ ok: true, shareId: 's1', artifactId: DOC, versionNo: 3, expiresAt: null })
    expect(decideLink(link({ pinnedVersion: 1, currentVersion: 7 }), NOW)).toMatchObject({ ok: true, versionNo: 1 })
  })

  test.each([
    ['unknown token', null, 'link_unknown'],
    ['revoked', link({ revokedAt: NOW - 1 }), 'link_revoked'],
    ['expired', link({ expiresAt: NOW }), 'link_expired'],
    ['the org turned external sharing off', link({ externalSharingEnabled: false }), 'external_sharing_off'],
    ['in the trash', link({ artifactDeletedAt: NOW - 1 }), 'trashed'],
    [
      'nothing saved yet (the draft is never shown)',
      link({ currentVersion: 0, versionExists: false }),
      'no_saved_version',
    ],
    ['the pinned version is not there', link({ pinnedVersion: 9, versionExists: false }), 'no_saved_version'],
    ['a share that is not a link', link({ subjectType: 'user' }), 'link_unknown'],
    ['a link with a stronger role', link({ role: 'editor' }), 'link_unknown'],
  ] as const)('%s → 404, with the same answer as any other reason', (_label, facts, detail) => {
    const decision = decideLink(facts, NOW)
    expect(decision).toEqual({ ok: false, status: 404, reason: 'not_found', detail })
    if (!decision.ok) expect(denyResponse(decision)).toEqual(denyResponse(decideLink(null, NOW) as never))
  })

  test('a link whose limit is not a number is refused as expired', () => {
    for (const expiresAt of ['never', '2999-01-01', '', Number.NaN]) {
      expect(decideLink(link({ expiresAt: expiresAt as never }), NOW)).toMatchObject({
        ok: false,
        detail: 'link_expired',
      })
    }
  })

  test('turning external sharing back on makes the same link work again', () => {
    expect(decideLink(link({ externalSharingEnabled: false }), NOW).ok).toBe(false)
    expect(decideLink(link({ externalSharingEnabled: true }), NOW).ok).toBe(true)
  })

  test('a link that expires later still works one millisecond before', () => {
    expect(decideLink(link({ expiresAt: NOW + 1 }), NOW)).toMatchObject({ ok: true, expiresAt: NOW + 1 })
  })
})
