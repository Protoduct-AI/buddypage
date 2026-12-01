import { describe, expect, test } from 'bun:test'
import {
  ARTIFACT_ROLES,
  ORG_ROLES,
  SHARE_ROLES,
  SHARE_SUBJECT_TYPES,
  isArtifactKind,
  isArtifactRole,
  isOrgAdmin,
  isOrgMember,
  isOrgRole,
  isShareRole,
  isShareSubjectType,
  roleAtLeast,
  strongerRole,
} from '@app/shared'

// 役割と種類の言葉を確かめる関数（@app/shared の roles.ts）。要求で受け取った値は、これを通してから使う。
//
// 最初の2本は、Glance の lib/visibility.test.ts の isVisibility の2本を、新しい言葉に書き直したもの。
// 公開範囲の段階（private／members／team／public）は無くなり、「共有で渡せる役割」と「共有の相手の種類」に
// なった。古い値を読み替える normalizeVisibility の3本は、読み替える古い値が無いので、落とした
// （了承: 仕様設計、2026-11-24。止め置きの台帳（T1-3））。
describe('share roles and subject types accepted on the wire', () => {
  test('accepts the three share roles and the three subject types', () => {
    for (const v of ['viewer', 'commenter', 'editor']) expect(isShareRole(v)).toBe(true)
    for (const v of ['user', 'org', 'link']) expect(isShareSubjectType(v)).toBe(true)
    expect([...SHARE_ROLES]).toEqual(['viewer', 'commenter', 'editor'])
    expect([...SHARE_SUBJECT_TYPES]).toEqual(['user', 'org', 'link'])
  })

  test('rejects owner (never given by a share), words reserved for later stages, old tier names and junk', () => {
    expect(isShareRole('owner')).toBe(false)
    for (const v of ['group', 'email', 'team', 'members', 'private', 'public'])
      expect(isShareSubjectType(v)).toBe(false)
    for (const v of ['', 'Viewer', ' viewer', 'admin', undefined, null, 5, ['viewer']]) {
      expect(isShareRole(v)).toBe(false)
      expect(isShareSubjectType(v)).toBe(false)
    }
  })
})

describe('role helpers', () => {
  test('artifact roles are ordered weakest first; owner is the strongest', () => {
    expect([...ARTIFACT_ROLES]).toEqual(['viewer', 'commenter', 'editor', 'owner'])
    expect(roleAtLeast('editor', 'commenter')).toBe(true)
    expect(roleAtLeast('commenter', 'commenter')).toBe(true)
    expect(roleAtLeast('viewer', 'commenter')).toBe(false)
    expect(strongerRole('viewer', 'editor')).toBe('editor')
    expect(strongerRole('editor', 'viewer')).toBe('editor')
    expect(strongerRole(null, 'viewer')).toBe('viewer')
    expect(strongerRole(null, null)).toBeNull()
  })

  test('guards for the other vocabularies', () => {
    expect(isArtifactRole('owner')).toBe(true)
    expect(isArtifactRole('link')).toBe(false)
    // 組織の役割は、弱い順。ゲスト（組織の外の人）は、メンバーより下で、メンバーではない。
    expect([...ORG_ROLES]).toEqual(['guest', 'member', 'admin', 'owner'])
    expect(isOrgRole('guest')).toBe(true)
    expect(isOrgRole('superadmin')).toBe(false)
    expect(isOrgMember('guest') || isOrgMember(null)).toBe(false)
    expect(isOrgMember('member') && isOrgMember('admin') && isOrgMember('owner')).toBe(true)
    expect(isOrgAdmin('admin') && isOrgAdmin('owner')).toBe(true)
    expect(isOrgAdmin('guest') || isOrgAdmin('member') || isOrgAdmin(null)).toBe(false)
    expect(isArtifactKind('doc') && isArtifactKind('board')).toBe(true)
    // page は TP-2 で種類に足した（作れる種類には、まだ入れない）。
    expect(isArtifactKind('page')).toBe(true)
    expect(isArtifactKind('bogus')).toBe(false)
  })
})
