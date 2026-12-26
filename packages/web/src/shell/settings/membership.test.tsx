// 設定の画面の「あなたの所属」（TK-1d）: オーナーを渡す・この組織から抜ける。確かめの窓、日本語と英語。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import { setLocale } from '@/i18n'
import { currentOrgState, resetCurrentOrg } from '@/lib/current-org'
import { ORG, fakeServer, member, openSettingsTab, renderSettings, SETTINGS } from './testing'

const TEAM = {
  org: { id: 'T', name: '営業チーム', kind: 'team' as const, externalSharingEnabled: true },
  settings: SETTINGS,
  role: 'owner' as const,
  canManage: true,
}

const PEOPLE = [
  member({ userId: 'me', name: '梅野', role: 'owner', isMe: true }),
  member({ userId: 'u2', name: '桜井', role: 'member' }),
  member({ userId: 'u3', name: '竹内', role: 'admin' }),
  member({ userId: 'g1', name: '外山', role: 'guest' }),
  member({ userId: 'x1', name: '止田', role: 'member', active: false }),
]

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  resetCurrentOrg({
    orgs: [
      { id: 'P', name: '梅野', kind: 'personal', role: 'owner' },
      { id: 'T', name: '営業チーム', kind: 'team', role: 'owner' },
    ],
    currentOrgId: 'T',
    teams: true,
  })
})
afterEach(() => {
  resetCurrentOrg()
  setLocale('ja')
})

const press = async (run: () => void) => {
  await act(async () => {
    run()
  })
}

describe('あなたの所属（設定。TK-1d）', () => {
  beforeEach(() => openSettingsTab('members'))
  test('オーナーを渡す: 渡せるのは生きているメンバーと管理者だけ。選ぶまで押せず、渡すと自分の役割が替わる', async () => {
    const server = fakeServer({ org: TEAM, members: PEOPLE })
    await renderSettings(server)
    const handButton = await screen.findByRole('button', { name: 'オーナーを渡す' })
    await press(() => fireEvent.click(handButton))
    const dialog = await screen.findByRole('dialog', { name: '「営業チーム」のオーナーを渡す' })
    const group = await within(dialog).findByRole('group', { name: '新しいオーナー' })
    const names = within(group)
      .getAllByRole('radio')
      .map((r) => r.closest('label')?.textContent ?? '')
    // 自分・ゲスト・無効な人は出ない。
    expect(names.map((n) => n.slice(0, 2))).toEqual(['桜井', '竹内'])
    const confirm = within(dialog).getByRole('button', { name: '渡す' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    await press(() => fireEvent.click(within(group).getAllByRole('radio')[0]))
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: 'メンバー' })))
    expect(confirm.disabled).toBe(false)
    await press(() => fireEvent.click(confirm))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/orgs/T/owner')?.body).toEqual({
      userId: 'u2',
      keepAs: 'member',
    })
    expect(currentOrgState().orgs.find((o) => o.id === 'T')?.role).toBe('member')
    // 読み直して、渡すボタンは消える（もう owner ではない）。
    await waitFor(() => expect(screen.queryByRole('button', { name: 'オーナーを渡す' })).toBeNull())
    expect(screen.getByRole('button', { name: 'この組織から抜ける' })).toBeTruthy()
  })

  test('抜ける: 確かめの窓に取り消す共有の数を出し、抜けると切り替えから外して残りの組織へ', async () => {
    const server = fakeServer({ org: { ...TEAM, role: 'member', canManage: false }, members: PEOPLE })
    server.store.leave = { owned: 0, sharesRevoked: 3, lastOwner: false }
    await renderSettings(server)
    expect(screen.queryByRole('button', { name: 'オーナーを渡す' })).toBeNull()
    const leaveButton = await screen.findByRole('button', { name: 'この組織から抜ける' })
    await press(() => fireEvent.click(leaveButton))
    const dialog = await screen.findByRole('dialog', { name: '「営業チーム」から抜けますか' })
    expect(await within(dialog).findByText(/共有 3 件も取り消されます/)).toBeTruthy()
    expect(within(dialog).getByText(/ほかの組織ではそのまま使えます/)).toBeTruthy()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '抜ける' })))
    await waitFor(() => expect(screen.getByText('list page')).toBeTruthy())
    expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/orgs/T/leave')?.body).toEqual({
      transferTo: null,
    })
    expect(currentOrgState().orgs.map((o) => o.id)).toEqual(['P'])
    await waitFor(() => expect(server.calls.find((c) => c.method === 'PUT')?.body).toEqual({ orgId: 'P' }))
  })

  test('抜ける: 持ち物があれば引き継ぐ人を選ぶまで押せない', async () => {
    const server = fakeServer({ org: { ...TEAM, role: 'admin' }, members: PEOPLE })
    server.store.leave = { owned: 2, sharesRevoked: 0, lastOwner: false }
    await renderSettings(server)
    const leaveButton = await screen.findByRole('button', { name: 'この組織から抜ける' })
    await press(() => fireEvent.click(leaveButton))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText(/持ち主の文書・ボードが 2 件/)).toBeTruthy()
    const group = within(dialog).getByRole('group', { name: '引き継ぐ人' })
    expect(within(group).getAllByRole('radio')).toHaveLength(2)
    const confirm = within(dialog).getByRole('button', { name: '抜ける' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    await press(() => fireEvent.click(within(group).getAllByRole('radio')[1]))
    await press(() => fireEvent.click(confirm))
    await waitFor(() => expect(screen.getByText('list page')).toBeTruthy())
    expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/orgs/T/leave')?.body).toEqual({
      transferTo: 'u3',
    })
  })

  test('抜ける: 最後のオーナーには理由だけを出し、抜けるボタンを出さない。断られたら理由を窓に出す', async () => {
    const server = fakeServer({ org: TEAM, members: PEOPLE })
    server.store.leave = { owned: 0, sharesRevoked: 0, lastOwner: true }
    await renderSettings(server)
    const leaveButton = await screen.findByRole('button', { name: 'この組織から抜ける' })
    await press(() => fireEvent.click(leaveButton))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText(/ただ1人のオーナーです/)).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: '抜ける' })).toBeNull()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' })))
    // 下見の後にサーバーの様子が変わった: 断りの理由を出す。
    server.store.leave = { owned: 0, sharesRevoked: 0, lastOwner: false }
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'この組織から抜ける' })))
    const again = await screen.findByRole('dialog')
    await within(again).findByRole('button', { name: '抜ける' })
    server.store.failNext = { status: 409, error: 'last_owner' }
    await press(() => fireEvent.click(within(again).getByRole('button', { name: '抜ける' })))
    expect(await within(again).findByRole('alert')).toBeTruthy()
    expect(currentOrgState().orgs.map((o) => o.id)).toEqual(['P', 'T'])
  })

  test('人ごとの組織・セルフホストの組織には出さない', async () => {
    resetCurrentOrg({
      orgs: [{ id: 'org-1', name: '見本の会社', kind: 'instance', role: 'admin' }],
      currentOrgId: 'org-1',
    })
    await renderSettings(fakeServer({ org: ORG, members: PEOPLE }))
    await screen.findByRole('region', { name: 'メンバー' })
    expect(screen.queryByRole('button', { name: 'この組織から抜ける' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'あなたの所属' })).toBeNull()
  })

  test('英語', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ org: TEAM, members: PEOPLE }))
    expect(await screen.findByRole('heading', { name: 'Your membership' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hand over ownership' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Leave this organization' })).toBeTruthy()
  })
})
