// 組織の決まり（TC-3。管理者の設定）と、監査の記録の画面のテスト。
// React の更新を起こす操作は、全部 act の中（press）で行う。要素が無いことは `=== null` で確かめる（settings.test.tsx と同じ）。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { resetPreferences } from '@/lib/preferences'
import { safeReportHref } from '@/shell/public'
import { press } from '@/shell/list/testing'
import { fakeServer, ORG, openSettingsTab, renderSettings, SETTINGS } from './testing'
import type { AuditItem } from './api'

beforeEach(() => {
  resetPreferences()
  localStorage.clear()
  setLocale('ja')
})

const rules = () => screen.findByRole('region', { name: '組織の決まり' })

describe('organization rules (TC-3)', () => {
  beforeEach(() => openSettingsTab('rules'))
  test('an admin turns public links, pages and agents off and on: each sends only that setting, the words change', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const region = await rules()
    for (const [name, key] of [
      ['公開リンク', 'publicLinks'],
      ['ページ', 'pages'],
      ['エージェント（API キーと MCP）', 'agents'],
    ] as const) {
      const sw = within(region).getByRole('switch', { name })
      expect(sw.getAttribute('aria-checked')).toBe('true')
      expect(sw.textContent).toContain('オン')
      await press(() => fireEvent.click(sw))
      const patch = server.calls.filter((c) => c.method === 'PATCH').at(-1)
      expect(patch).toMatchObject({ path: '/api/org', body: { orgId: 'org-1', settings: { [key]: false } } })
      await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
      expect(sw.textContent).toContain('オフ')
      // 説明が、スイッチの読み上げにつながっている。
      expect(sw.getAttribute('aria-describedby')).toBeTruthy()
    }
  })

  test('who can invite is a two-choice radio group; choosing "members too" sends it', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const region = await rules()
    const group = within(region).getByRole('radiogroup', { name: '組織に人を招ける人' })
    expect((within(group).getByRole('radio', { name: '管理者だけ' }) as HTMLInputElement).checked).toBe(true)
    await press(() => fireEvent.click(within(group).getByRole('radio', { name: 'メンバーも' })))
    expect(server.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({
      orgId: 'org-1',
      settings: { invitePolicy: 'members' },
    })
    await waitFor(() =>
      expect((within(group).getByRole('radio', { name: 'メンバーも' }) as HTMLInputElement).checked).toBe(true),
    )
  })

  test('domains: one per line (commas and spaces too) are sent as a list; a refused list keeps the text and says why', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const region = await rules()
    const box = within(region).getByLabelText('ドメイン（1行に1つ）') as HTMLTextAreaElement
    const save = () => within(box.closest('form') as HTMLElement).getByRole('button', { name: '保存' })
    expect((save() as HTMLButtonElement).disabled).toBe(true)
    await press(() => fireEvent.change(box, { target: { value: 'example.com\npartner.example, other.example' } }))
    await press(() => fireEvent.click(save()))
    expect(server.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({
      orgId: 'org-1',
      settings: { inviteDomains: ['example.com', 'partner.example', 'other.example'] },
    })
    await press(() => fireEvent.change(box, { target: { value: 'not a domain' } }))
    await press(() => fireEvent.click(save()))
    expect(await screen.findByText(/値の形が違います/)).toBeTruthy()
    expect(box.value).toBe('not a domain')
  })

  test('a broken saved domain list is announced', async () => {
    await renderSettings(fakeServer({ org: { ...ORG, settings: { ...SETTINGS, inviteDomainsBroken: true } } }))
    const region = await rules()
    expect(within(region).getByRole('alert').textContent).toContain('今はだれも招けません')
  })

  test('the report address is saved, and cleared with an empty field', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const region = await rules()
    const input = within(region).getByLabelText('通報の宛先（URL かメール）')
    const form = input.closest('form') as HTMLElement
    await press(() => fireEvent.change(input, { target: { value: ' https://example.com/report ' } }))
    await press(() => fireEvent.click(within(form).getByRole('button', { name: '保存' })))
    expect(server.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({
      orgId: 'org-1',
      settings: { reportContact: 'https://example.com/report' },
    })
    await press(() => fireEvent.change(input, { target: { value: '' } }))
    await press(() => fireEvent.click(within(form).getByRole('button', { name: '保存' })))
    expect(server.calls.filter((c) => c.method === 'PATCH').at(-1)?.body).toEqual({
      orgId: 'org-1',
      settings: { reportContact: null },
    })
  })

  test('a member sees the rules as words, with no switch, field or radio, and no audit log', async () => {
    await renderSettings(
      fakeServer({
        org: {
          ...ORG,
          role: 'member',
          canManage: false,
          settings: { ...SETTINGS, agents: false, inviteDomains: ['example.com'] },
        },
      }),
    )
    const region = await rules()
    expect(within(region).queryByRole('switch') === null).toBe(true)
    expect(within(region).queryByRole('radiogroup') === null).toBe(true)
    expect(within(region).queryByRole('textbox') === null).toBe(true)
    expect(region.textContent).toContain('この決まりを変えられるのは、組織の管理者だけです。')
    expect(region.textContent).toContain('example.com')
    expect(screen.queryByRole('region', { name: '監査の記録' }) === null).toBe(true)
    // R1: 記録のタブも出ない。
    const tabs = screen.getByRole('navigation', { name: '設定の区分' })
    expect(within(tabs).queryByRole('link', { name: '記録' }) === null).toBe(true)
  })

  test('a member may invite (as member only) when the rule says "members too"', async () => {
    await renderSettings(
      fakeServer({
        org: { ...ORG, role: 'member', canManage: false, settings: { ...SETTINGS, invitePolicy: 'members' } },
      }),
      '/settings?tab=members',
    )
    const invite = await screen.findByRole('region', { name: '人を招く' })
    const role = within(invite).getByLabelText('招く役割') as HTMLSelectElement
    expect([...role.options].map((o) => o.value)).toEqual(['member'])
  })

  test('a member does not get the invite form when only admins may invite', async () => {
    await renderSettings(fakeServer({ org: { ...ORG, role: 'member', canManage: false } }), '/settings?tab=members')
    await screen.findByRole('region', { name: 'メンバー' })
    expect(screen.queryByRole('region', { name: '人を招く' }) === null).toBe(true)
  })
})

describe('audit log (TC-3)', () => {
  beforeEach(() => openSettingsTab('audit'))
  const item = (n: number, fields: Partial<AuditItem> = {}): AuditItem => ({
    id: `a${n}`,
    at: '2026-11-28T03:04:00.000Z',
    action: 'share.create',
    actor: { via: 'session', userId: 'u1', name: '田中', credentialId: null, requestedBy: null },
    targetType: 'share',
    targetId: `s${n}`,
    artifactId: 'doc-1',
    detail: { role: 'viewer' },
    ...fields,
  })

  test('admins see the table (10 rows first), the CSV link and "show more"; settings changes show before → after', async () => {
    const audit = [
      item(1, {
        action: 'org.settings.update',
        detail: { before: { agents: true }, after: { agents: false } },
      }),
      item(2, { actor: { via: 'api_key', userId: 'u2', name: '佐藤', credentialId: 'k', requestedBy: 'u2' } }),
      ...Array.from({ length: 60 }, (_, i) => item(i + 3)),
    ]
    const server = fakeServer({ audit })
    await renderSettings(server)
    const region = await screen.findByRole('region', { name: '監査の記録' })
    const csv = within(region).getByRole('link', { name: 'CSV で書き出す' })
    expect(csv.getAttribute('href')).toBe('/api/org/audit.csv?orgId=org-1')
    expect(csv.hasAttribute('download')).toBe(true)
    const table = within(region).getByRole('group', { name: '監査の記録の表' })
    // R1: 最初は 10 行（見出しの行を足して 11）。
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(11))
    expect(table.textContent).toContain('エージェント（API キーと MCP）: オン → オフ')
    expect(table.textContent).toContain('佐藤 のエージェント')
    const pages = () => server.calls.filter((c) => c.path.startsWith('/api/org/audit')).length
    const asked = pages()
    // 読み込み済みの分（1ページ目の残り 40 行）を先に足す（サーバーには聞かない）。
    await press(() => fireEvent.click(within(region).getByRole('button', { name: 'もっと見る' })))
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(51))
    expect(pages()).toBe(asked)
    // 読み込み済みを出し切ったら、次のページを読む。
    await press(() => fireEvent.click(within(region).getByRole('button', { name: 'もっと見る' })))
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(63))
    expect(pages()).toBe(asked + 1)
    expect(within(region).queryByRole('button', { name: 'もっと見る' }) === null).toBe(true)
  })

  test('an empty log says so', async () => {
    await renderSettings(fakeServer())
    const region = await screen.findByRole('region', { name: '監査の記録' })
    expect(await within(region).findByText('まだ記録はありません')).toBeTruthy()
  })
})

describe('report link on public pages', () => {
  test('only https and mailto addresses are used', () => {
    expect(safeReportHref('https://example.com/r')).toBe('https://example.com/r')
    expect(safeReportHref('mailto:abuse@example.com')).toBe('mailto:abuse@example.com')
    for (const bad of ['javascript:alert(1)', 'http://example.com', 'https://a b', 'data:text/html,x', 42, null]) {
      expect(safeReportHref(bad)).toBe(null)
    }
  })
})
