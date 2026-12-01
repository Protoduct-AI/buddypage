import { describe, expect, test } from 'bun:test'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../db/seed'
import { makeDb } from '../test/harness'
import { authorize } from './index'

// Glance の db/shares.test.ts（resolveShareRole の4本）を、新しい共有の表に書き直したもの
// （止め置きの台帳（T1-3））。役割を読む関数は、権限の判定（authorize）に1つにまとめた。
//
// 変わった前提（SPEC 5.2 の shares）:
//   - 役割は viewer／editor の2つから、viewer／commenter／editor の3つになった。
//   - 元の「グループあての共有は、編集の役割にならない（null）」は、成り立たなくなった。新しい「組織の全員」
//     あての共有は、役割を持つ（3本目。答えが null から、その共有の役割に変わった）。
//   - 元のグループ（ほかのスペースのメンバー）にあたる「ほかの組織あての共有」は、役割にならない（3本目の後半）。
describe('the role a share gives — direct share, org share, none', () => {
  async function fixture() {
    const db = makeDb()
    const acme = await seedOrg(db, { id: 'acme' })
    const other = await seedOrg(db, { id: 'other' })
    for (const id of ['owner', 'ed', 'vw', 'grp', 'stranger']) {
      await seedUser(db, { id })
      await seedMember(db, acme, id)
    }
    await seedUser(db, { id: 'elsewhere' })
    await seedMember(db, other, 'elsewhere')
    const site = await seedArtifact(db, { id: 'site', orgId: acme, ownerId: 'owner' })
    await seedShare(db, { artifactId: site, userId: 'ed', role: 'editor', createdBy: 'owner' })
    await seedShare(db, { artifactId: site, userId: 'vw', role: 'viewer', createdBy: 'owner' })
    const roleOf = async (userId: string) => {
      const decision = await authorize(db, { via: 'session', userId }, site, 'artifact.read')
      return decision.ok ? decision.role : null
    }
    return { db, site, acme, other, roleOf }
  }

  test('direct editor share resolves to "editor"', async () => {
    const { roleOf } = await fixture()
    expect(await roleOf('ed')).toBe('editor')
  })

  test('direct viewer share resolves to "viewer"', async () => {
    const { roleOf } = await fixture()
    expect(await roleOf('vw')).toBe('viewer')
  })

  test('an org share gives its own role to every member of that org — and nothing to another org', async () => {
    const { db, site, acme, other, roleOf } = await fixture()
    expect(await roleOf('grp')).toBeNull()
    await seedShare(db, { artifactId: site, orgId: acme, role: 'commenter', createdBy: 'owner' })
    expect(await roleOf('grp')).toBe('commenter')
    // 直接の共有のほうが強ければ、そちらが効く。弱ければ、組織の共有が効く。
    expect(await roleOf('ed')).toBe('editor')
    expect(await roleOf('vw')).toBe('commenter')
    // ほかの組織あての共有は、その組織のメンバーにも、役割にならない。
    await seedShare(db, { artifactId: site, orgId: other, role: 'editor', createdBy: 'owner' })
    expect(await roleOf('elsewhere')).toBeNull()
  })

  test('no share at all → null', async () => {
    const { roleOf } = await fixture()
    expect(await roleOf('stranger')).toBeNull()
  })
})
