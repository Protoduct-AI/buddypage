// 設定の画面の「チームの組織」（TK-1b）: 今の組織を読む、名前を変える、空の組織を消す。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import { setLocale } from '@/i18n'
import { currentOrgState, resetCurrentOrg } from '@/lib/current-org'
import { ORG, fakeServer, openSettingsTab, renderSettings, SETTINGS } from './testing'

const TEAM = {
  org: { id: 'T', name: '営業チーム', kind: 'team' as const, externalSharingEnabled: true },
  settings: SETTINGS,
  role: 'owner' as const,
  canManage: true,
}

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
afterEach(() => resetCurrentOrg())

const press = async (run: () => void) => {
  await act(async () => {
    run()
  })
}

describe('チームの組織（設定。TK-1b）', () => {
  beforeEach(() => openSettingsTab('rules'))
  test('今の組織の設定を読む（orgId を送る）', async () => {
    const server = fakeServer({ org: TEAM })
    await renderSettings(server)
    expect(await screen.findByRole('heading', { level: 2, name: '営業チーム' })).toBeTruthy()
    expect(server.calls.some((c) => c.method === 'GET' && c.path === '/api/org?orgId=T')).toBe(true)
    expect(server.calls.some((c) => c.path === '/api/org')).toBe(false)
  })

  test('名前を変える: 窓で直すと、見出しと切り替えの名前が替わる', async () => {
    const server = fakeServer({ org: TEAM })
    await renderSettings(server)
    await press(() => fireEvent.click(screen.getByRole('button', { name: '名前を変える' })))
    const dialog = await screen.findByRole('dialog', { name: '組織の名前を変える' })
    const input = within(dialog).getByRole('textbox', { name: '組織の名前' }) as HTMLInputElement
    expect(input.value).toBe('営業チーム')
    await press(() => fireEvent.change(input, { target: { value: '営業部' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    expect(await screen.findByRole('heading', { level: 2, name: '営業部' })).toBeTruthy()
    expect(server.calls.find((c) => c.method === 'PATCH' && c.path === '/api/orgs/T')?.body).toEqual({ name: '営業部' })
    expect(currentOrgState().orgs.find((o) => o.id === 'T')?.name).toBe('営業部')
  })

  test('消す: 中身が残っていれば理由を出し、空なら消して、残りの組織に替える', async () => {
    const server = fakeServer({ org: TEAM })
    server.store.orgNotEmpty = true
    await renderSettings(server)
    const remove = await screen.findByRole('button', { name: '組織を消す' })
    await press(() => fireEvent.click(remove))
    const ask = await screen.findByRole('alertdialog', { name: '「営業チーム」を消しますか' })
    await press(() => fireEvent.click(within(ask).getByRole('button', { name: '消す' })))
    expect(await screen.findByText(/文書（ごみ箱の中を含む）か、ほかのメンバーが残っています。/)).toBeTruthy()
    server.store.orgNotEmpty = false
    await press(() => fireEvent.click(screen.getByRole('button', { name: '組織を消す' })))
    const again = await screen.findByRole('alertdialog')
    await press(() => fireEvent.click(within(again).getByRole('button', { name: '消す' })))
    await waitFor(() => expect(screen.getByText('list page')).toBeTruthy())
    expect(server.calls.filter((c) => c.method === 'DELETE' && c.path === '/api/orgs/T')).toHaveLength(2)
    // 残りの先頭（自分の組織）を覚え直す。
    await waitFor(() => expect(server.calls.find((c) => c.method === 'PUT')?.body).toEqual({ orgId: 'P' }))
  })

  test('admin には名前を変えるだけを出し、消すは出さない。人ごとの組織・セルフホストには、この区切りを出さない', async () => {
    await renderSettings(fakeServer({ org: { ...TEAM, role: 'admin' } }))
    expect(await screen.findByRole('button', { name: '名前を変える' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '組織を消す' })).toBeNull()
  })

  test('セルフホストの組織（instance）には出さない', async () => {
    resetCurrentOrg({
      orgs: [{ id: 'org-1', name: '見本の会社', kind: 'instance', role: 'admin' }],
      currentOrgId: 'org-1',
    })
    await renderSettings(fakeServer({ org: ORG }))
    await screen.findByText('見本の会社')
    expect(screen.queryByRole('button', { name: '名前を変える' })).toBeNull()
    expect(screen.queryByRole('button', { name: '組織を消す' })).toBeNull()
  })
})
