// ゲスト（組織の外の人。SPEC 9.1、authz/README.md の 4章）の列。
// - 効くのは、その人あての共有だけ。フォルダは見えない。組織に対する操作（作る・フォルダ）は1つもできない。
// - 組織の外部共有がオフの間は、何も見えない（無い文書と同じ 404）。
// - 複製はできるが、行き先は自分が作れる組織だけ（元の組織にも、元の組織のフォルダにも置けない）。
import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { artifacts, orgs, pins } from '../db/schema'
import { seedMember } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { routeFixture } from './artifacts.fixture.test'

const TITLE = 'ゲスト確認_50%'
const guests = ['guestEditor', 'guestCommenter', 'guestViewer', 'guestNoShare'] as const

const ids = async (response: Response) => {
  expect(response.status).toBe(200)
  return ((await response.json()).items as { id: string }[]).map((item) => item.id)
}
const expectHidden = async (response: Response) => {
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual(NOT_FOUND_BODY)
}

describe('guest columns: list, filters, search, detail, pin, folders and creation', () => {
  for (const external of [true, false]) {
    for (const who of guests) {
      test(`${who}, external sharing ${external ? 'on' : 'off'}`, async () => {
        const t = await routeFixture()
        const guest = t.cast[who]
        const { doc, orgId } = t.cast
        await t.db.update(artifacts).set({ folderId: t.folder, title: TITLE }).where(eq(artifacts.id, doc))
        const shared = who !== 'guestNoShare'
        // ピンは、外部共有がオンの間に付けておく（オフにした後、ピンの一覧から消えることも確かめる）。
        if (shared) expect((await t.request('PUT', `/artifacts/${doc}/pin`, undefined, guest)).status).toBe(200)
        if (!external) await t.db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, orgId))
        const sees = external && shared
        const visible = sees ? [doc] : []

        expect(await ids(await t.request('GET', '/artifacts', undefined, guest))).toEqual(visible)
        expect(await ids(await t.request('GET', '/artifacts?filter=mine', undefined, guest))).toEqual([])
        expect(await ids(await t.request('GET', '/artifacts?filter=shared', undefined, guest))).toEqual(visible)
        expect(await ids(await t.request('GET', '/artifacts?filter=pinned', undefined, guest))).toEqual(visible)
        expect(
          await ids(await t.request('GET', `/artifacts?q=${encodeURIComponent(TITLE)}`, undefined, guest)),
        ).toEqual(visible)
        expect(await ids(await t.request('GET', `/artifacts?orgId=${orgId}`, undefined, guest))).toEqual(visible)
        // フォルダで絞っても、ゲストには何も返さない（フォルダが見えないので、どのフォルダに入っているかも出さない）。
        expect(await ids(await t.request('GET', `/artifacts?folderId=${t.folder}`, undefined, guest))).toEqual([])

        const detail = await t.request('GET', `/artifacts/${doc}`, undefined, guest)
        if (sees) {
          expect(detail.status).toBe(200)
          const view = await detail.json()
          expect(view).toMatchObject({ id: doc, folderId: null, pinned: true })
          expect(view).not.toHaveProperty('sharing')
          const [row] = (await (await t.request('GET', '/artifacts', undefined, guest)).json()).items
          // 一覧の行だけに、下見の番号（TH-4）と項目のプロジェクト（T3c）が付く。残りは詳しい表示と同じ。
          // ゲストには、メンバーでないプロジェクト（ここは整理だけ）は見えない。
          const { previewRev, project, ...rest } = row
          expect(previewRev).toBeNull()
          expect(project).toBeNull()
          expect(rest).toEqual(view)
        } else {
          await expectHidden(detail)
        }

        const unpin = await t.request('DELETE', `/artifacts/${doc}/pin`, undefined, guest)
        if (sees) expect(unpin.status).toBe(200)
        else await expectHidden(unpin)
        // 見えない間に、ピンの行を外したり足したりしない。
        expect(await t.db.select().from(pins).where(eq(pins.userId, guest))).toHaveLength(shared && !sees ? 1 : 0)

        // 組織に対する操作: オンの間は 403（役割が足りない）、オフの間は 404（組織ごと見えない）。
        const orgAnswer = external ? 403 : 404
        const folderList = await t.request('GET', `/folders?orgId=${orgId}`, undefined, guest)
        expect(folderList.status).toBe(orgAnswer)
        const folderCreate = await t.request('POST', '/folders', { orgId, name: 'ゲストのフォルダ' }, guest)
        expect(folderCreate.status).toBe(orgAnswer)
        const folderRename = await t.request('PATCH', `/folders/${t.folder}`, { name: '改名' }, guest)
        await expectHidden(folderRename)
        const create = await t.request('POST', '/artifacts', { kind: 'doc', orgId }, guest)
        expect(create.status).toBe(orgAnswer)
        if (!external) {
          for (const res of [folderList, folderCreate, create]) expect(await res.json()).toEqual(NOT_FOUND_BODY)
        }

        // 複製: 自分の組織が無いゲストは、見えれば「行き先が要る」（422）、見えなければ 404。
        const copy = await t.request('POST', `/artifacts/${doc}/duplicate`, {}, guest)
        if (sees) {
          expect(copy.status).toBe(422)
          expect((await copy.json()).error).toBe('destination_required')
        } else {
          await expectHidden(copy)
        }

        // どの答えでも、元の組織にゲストの行は増えない。
        expect(
          await t.db
            .select({ id: artifacts.id })
            .from(artifacts)
            .where(and(eq(artifacts.orgId, orgId), eq(artifacts.ownerId, guest))),
        ).toEqual([])
      })
    }
  }
})

describe('guest duplicate destination', () => {
  test('a guest cannot place a copy in the source organization or any of its folders', async () => {
    const t = await routeFixture()
    const guest = t.cast.guestViewer
    const { doc, orgId, otherOrgId } = t.cast
    const path = `/artifacts/${doc}/duplicate`
    const send = (body: Record<string, unknown>) => t.request('POST', path, body, guest)

    // 元の組織を名指し: 作れないので 403。フォルダを足しても同じ。
    expect((await send({ orgId })).status).toBe(403)
    expect((await send({ orgId, folderId: t.folder })).status).toBe(403)
    // 組織を言わずに元の組織のフォルダだけを指す: 元の組織へは落ちない。自分の組織が無いので 422。
    const noHome = await send({ folderId: t.folder })
    expect(noHome.status).toBe(422)
    expect((await noHome.json()).error).toBe('destination_required')

    // 自分が作れる組織ができても、元の組織のフォルダは行き先にできない（無いフォルダと同じ答え）。
    await seedMember(t.db, otherOrgId, guest)
    for (const body of [{ folderId: t.folder }, { orgId: otherOrgId, folderId: t.folder }]) {
      const res = await send(body)
      expect(res.status).toBe(422)
      expect((await res.json()).error).toBe('folder_not_found')
    }
    expect((await send({ orgId, folderId: t.otherFolder })).status).toBe(403)

    // 自分の組織と、そのフォルダなら置ける。
    const ok = await send({ orgId: otherOrgId, folderId: t.otherFolder })
    expect(ok.status).toBe(201)
    expect(await ok.json()).toMatchObject({ orgId: otherOrgId, folderId: t.otherFolder, role: 'owner' })

    const copies = await t.db
      .select({ orgId: artifacts.orgId, folderId: artifacts.folderId })
      .from(artifacts)
      .where(eq(artifacts.copiedFromArtifactId, doc))
    expect(copies).toEqual([{ orgId: otherOrgId, folderId: t.otherFolder }])
  })

  test('a guest who is also a member elsewhere defaults to an organization they can create in', async () => {
    const t = await routeFixture()
    const guest = t.cast.guestEditor
    await seedMember(t.db, t.cast.otherOrgId, guest)
    const res = await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, {}, guest)
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ orgId: t.cast.otherOrgId, folderId: null })
  })

  test('a guest loses the copy route while external sharing is off, even with a home organization', async () => {
    const t = await routeFixture()
    const guest = t.cast.guestViewer
    await seedMember(t.db, t.cast.otherOrgId, guest)
    await t.db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, t.cast.orgId))
    await expectHidden(
      await t.request('POST', `/artifacts/${t.cast.doc}/duplicate`, { orgId: t.cast.otherOrgId }, guest),
    )
    expect(
      await t.db.select({ id: artifacts.id }).from(artifacts).where(eq(artifacts.copiedFromArtifactId, t.cast.doc)),
    ).toEqual([])
  })
})
