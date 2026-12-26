// 設定のタブ（R1。SPEC_oss_release_v01 4.1）のテスト。
// React の更新を起こす操作は、全部 act の中（press）で行う。要素が無いことは `=== null` で確かめる。
import { beforeEach, describe, expect, test } from 'bun:test'
import { type OrgAllowance, orgKindRules } from '@app/shared'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { setLocale } from '@/i18n'
import { resetPreferences } from '@/lib/preferences'
import { press } from '@/shell/list/testing'
import { fakeServer, ORG, renderSettings } from './testing'
import { readTabFromLocation, SECTION_TAB, SettingsTabs, tabSearch } from './tabs'

beforeEach(() => {
  resetPreferences()
  localStorage.clear()
  setLocale('ja')
})

// 使用量のタブが出る上限（プランあり）。
const LIMITS: OrgAllowance = {
  orgId: 'org-1',
  source: 'plan',
  plan: 'free',
  items: {
    artifacts: { used: 1, max: 30, remaining: 29 },
    attachmentBytes: { used: 0, max: 100, remaining: 100 },
    publicLinks: { used: 0, max: 3, remaining: 3 },
    members: { used: 1, max: 1, remaining: 0 },
  },
  fileMaxBytes: 25,
  kinds: orgKindRules({ create: true, publicLink: true }),
  problems: [],
}

const nav = () => screen.getByRole('navigation', { name: '設定の区分' })
const tabNames = () =>
  within(nav())
    .getAllByRole('link')
    .map((a) => a.textContent)
const currentTab = () =>
  within(nav())
    .getAllByRole('link')
    .find((a) => a.getAttribute('aria-current') === 'page')

describe('settings tabs (R1)', () => {
  test('the URL: ?tab= picks a tab, a known # section wins, 自分 is the default', () => {
    expect(readTabFromLocation('', '')).toEqual({ wanted: 'me', section: null })
    expect(readTabFromLocation('?tab=audit', '')).toEqual({ wanted: 'audit', section: null })
    expect(readTabFromLocation('?tab=nope', '')).toEqual({ wanted: 'me', section: null })
    expect(readTabFromLocation('?tab=me', '#settings-keys')).toEqual({ wanted: 'agents', section: 'settings-keys' })
    expect(readTabFromLocation('?tab=rules', '#unknown')).toEqual({ wanted: 'rules', section: null })
    expect(tabSearch('?tab=rules&x=1', 'me')).toBe('?x=1')
    expect(tabSearch('', 'members')).toBe('?tab=members')
  })

  test('a broken # (malformed escape) does not throw and falls back to ?tab=', () => {
    expect(readTabFromLocation('', '#%')).toEqual({ wanted: 'me', section: null })
    expect(readTabFromLocation('?tab=audit', '#%E0')).toEqual({ wanted: 'audit', section: null })
  })

  test('every old # link has a tab', () => {
    for (const [id, tab] of [
      ['usage', 'usage'],
      ['settings-agents', 'agents'],
      ['settings-keys', 'agents'],
      ['settings-org', 'rules'],
      ['settings-admin', 'rules'],
      ['settings-invite', 'members'],
      ['settings-members', 'members'],
      ['settings-membership', 'members'],
      ['settings-audit', 'audit'],
    ] as const) {
      expect(SECTION_TAB[id]).toBe(tab)
    }
  })

  test('an admin sees the tabs in order; 自分 is open first, with its lead; clicking moves aria-current', async () => {
    await renderSettings(fakeServer({ limits: LIMITS }))
    await waitFor(() =>
      expect(tabNames()).toEqual(['自分', 'エージェント', '組織の決まり', 'メンバー', '使用量', '記録']),
    )
    expect(currentTab()?.textContent).toBe('自分')
    expect(screen.getByText('自分だけに効きます。')).toBeTruthy()
    expect(screen.getByRole('region', { name: '表示' })).toBeTruthy()
    // 組織の節は、開いたタブにしか出ない。
    expect(screen.queryByRole('region', { name: 'メンバー' }) === null).toBe(true)

    await press(() => fireEvent.click(within(nav()).getByRole('link', { name: 'エージェント' })))
    expect(currentTab()?.textContent).toBe('エージェント')
    expect(screen.getByText('自分のエージェントのつなぎ方です。')).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'エージェントをつなぐ' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '表示' }) === null).toBe(true)

    await press(() => fireEvent.click(within(nav()).getByRole('link', { name: '組織の決まり' })))
    expect(screen.getByText('組織の全員に効きます。')).toBeTruthy()
    // 外部共有は「共有」の小見出しの下。公開リンクとページも同じ小見出し。
    const sharing = await screen.findByRole('region', { name: '共有' })
    for (const name of ['外部共有', '公開リンク', 'ページ']) {
      expect(within(sharing).getByRole('switch', { name })).toBeTruthy()
    }
    const agents = screen.getByRole('region', { name: 'エージェント' })
    expect(within(agents).getByRole('switch', { name: 'エージェント（API キーと MCP）' })).toBeTruthy()
    const invite = screen.getByRole('region', { name: '招待と通報' })
    expect(within(invite).getByRole('radiogroup')).toBeTruthy()

    await press(() => fireEvent.click(within(nav()).getByRole('link', { name: '使用量' })))
    expect(await screen.findByRole('region', { name: '使用量' })).toBeTruthy()
    await press(() => fireEvent.click(within(nav()).getByRole('link', { name: '記録' })))
    expect(await screen.findByRole('region', { name: '監査の記録' })).toBeTruthy()
    expect(currentTab()?.textContent).toBe('記録')
  })

  test('a plain member: no 記録 tab; its URL shows 自分', async () => {
    await renderSettings(fakeServer({ org: { ...ORG, role: 'member', canManage: false } }), '/settings?tab=audit')
    await waitFor(() => expect(tabNames()).toEqual(['自分', 'エージェント', '組織の決まり', 'メンバー']))
    expect(currentTab()?.textContent).toBe('自分')
    expect(screen.getByRole('region', { name: '表示' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '監査の記録' }) === null).toBe(true)
  })

  test('a guest: only 自分 and エージェント; an org tab URL shows 自分', async () => {
    await renderSettings(fakeServer({ org: null }), '/settings?tab=rules')
    await waitFor(() => expect(currentTab()?.textContent).toBe('自分'))
    expect(tabNames()).toEqual(['自分', 'エージェント'])
  })

  for (const [hash, tab, focusName] of [
    ['#settings-keys', 'エージェント', /^API キー（上級者向け）/],
    ['#settings-agents', 'エージェント', 'エージェントをつなぐ'],
    ['#settings-org', '組織の決まり', '共有'],
    ['#settings-admin', '組織の決まり', '組織の決まり'],
    ['#settings-invite', 'メンバー', '人を招く'],
    ['#settings-members', 'メンバー', 'メンバー'],
    ['#settings-audit', '記録', '監査の記録'],
    ['#usage', '使用量', '使用量'],
  ] as const) {
    test(`old link /settings${hash} opens ${tab} and focuses the section`, async () => {
      await renderSettings(fakeServer({ limits: LIMITS }), `/settings${hash}`)
      await waitFor(() => expect(currentTab()?.textContent).toBe(tab))
      await waitFor(() => {
        const focused = document.activeElement as HTMLElement
        expect(
          focused?.id === `${hash.slice(1)}-title` || focused?.querySelector(`#${hash.slice(1)}-title`) !== null,
        ).toBe(true)
      })
      if (typeof focusName === 'string') expect(document.activeElement?.textContent).toContain(focusName)
      else expect(document.activeElement?.textContent).toMatch(focusName)
    })
  }

  test('#settings-keys opens the folded API keys', async () => {
    await renderSettings(fakeServer(), '/settings#settings-keys')
    const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'))
  })

  test('#settings-membership opens メンバー for a team org', async () => {
    await renderSettings(
      fakeServer({ org: { ...ORG, org: { ...ORG.org, kind: 'team' } } }),
      '/settings#settings-membership',
    )
    await waitFor(() => expect(currentTab()?.textContent).toBe('メンバー'))
  })

  test('one tab only: no tab row', () => {
    const router = createMemoryRouter([{ path: '/settings', element: <SettingsTabs tabs={['me']} current="me" /> }], {
      initialEntries: ['/settings'],
    })
    render(<RouterProvider router={router} />)
    expect(screen.queryByRole('navigation') === null).toBe(true)
  })

  test('English names', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ limits: LIMITS }))
    await waitFor(() =>
      expect(within(screen.getByRole('navigation', { name: 'Settings sections' })).getAllByRole('link').length).toBe(6),
    )
    expect(
      within(screen.getByRole('navigation', { name: 'Settings sections' }))
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['You', 'Agents', 'Organization rules', 'Members', 'Usage', 'Log'])
    expect(screen.getByText('These apply only to you.')).toBeTruthy()
  })
})
