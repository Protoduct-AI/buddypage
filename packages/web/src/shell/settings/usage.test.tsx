// 使用量の画面（TK-2。SPEC v08 の 7.2）。数と上限はサーバーの答え（/api/org/limits）だけから出す。
import { beforeEach, describe, expect, test } from 'bun:test'
import { type OrgAllowance, orgKindRules } from '@app/shared'
import { screen, waitFor, within } from '@testing-library/react'
import { formatDate, setLocale, t } from '@/i18n'
import { fakeServer, ORG, openSettingsTab, renderSettings } from './testing'
import { formatUsageBytes } from './usage'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const MIB = 1024 * 1024

function allowance(fields: Partial<OrgAllowance> = {}): OrgAllowance {
  return {
    orgId: 'org-1',
    source: 'plan',
    plan: 'free',
    items: {
      artifacts: { used: 30, max: 30, remaining: 0 },
      attachmentBytes: { used: 12 * MIB, max: 100 * MIB, remaining: 88 * MIB },
      publicLinks: { used: 5, max: 3, remaining: 0 },
      members: { used: 1, max: 1, remaining: 0 },
    },
    fileMaxBytes: 25 * MIB,
    kinds: { ...orgKindRules({ create: true, publicLink: true }), page: { create: true, publicLink: false } },
    problems: [],
    ...fields,
  }
}

const region = () => screen.findByRole('region', { name: '使用量' })

describe('settings > usage (TK-2)', () => {
  beforeEach(() => openSettingsTab('usage'))
  test('a plan: the plan, each item with numbers, limits shown in words, paused links and kinds off', async () => {
    await renderSettings(fakeServer({ limits: allowance() }))
    const usage = await region()
    // 差し込み口が無い（本体だけの画面）ときは、プランの ID をそのまま出す。
    expect(within(usage).getByText('プラン: free')).toBeTruthy()
    const list = within(usage).getByRole('list', { name: '使用量の一覧' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(4)
    expect(rows[0].textContent).toContain('アーティファクト')
    expect(rows[0].textContent).toContain('30 / 30')
    expect(within(rows[0]).getByText('上限に達しています')).toBeTruthy()
    expect(rows[1].textContent).toContain('12 MiB / 100 MiB')
    expect(within(rows[1]).queryByText('上限に達しています') === null).toBe(true)
    expect(within(rows[2]).getByText('上限を越えています')).toBeTruthy()
    // 読み上げ向けの文（「30 のうち 30」）もある。
    expect(within(rows[0]).getByText('30 のうち 30')).toBeTruthy()
    expect(usage.textContent).toContain('新しいほうの 2 つの公開リンクは止まっています')
    expect(usage.textContent).toContain('公開リンクを作れない種類: ページ')
    expect(usage.textContent).toContain('使っていないものを消すと、また作れます。')
    expect(usage.textContent).toContain('読む・書き出す・消すはいつでもできます')
  })

  test('one file (TD-7): one line under the list, not a new item; nothing when the server has no file limit', async () => {
    await renderSettings(fakeServer({ limits: allowance() }))
    const usage = await region()
    expect(within(usage).getAllByRole('listitem')).toHaveLength(4)
    expect(usage.textContent).toContain('1つのファイルの大きさ（画像のほか）: 25 MiB まで')
  })

  test('one file: no line when fileMaxBytes is null (no file limit) or missing (an older server)', async () => {
    const { unmount } = await renderSettings(fakeServer({ limits: allowance({ fileMaxBytes: null }) }))
    expect((await region()).textContent).not.toContain('1つのファイルの大きさ')
    unmount()
    const older = allowance()
    delete (older as Partial<OrgAllowance>).fileMaxBytes
    await renderSettings(fakeServer({ limits: older }), '/settings?tab=usage')
    expect((await region()).textContent).not.toContain('1つのファイルの大きさ')
  })

  test('TU-5: a new account sees how many links it can make until when; nothing without the field', async () => {
    const until = new Date(2026, 11, 27, 9, 30).getTime()
    const { unmount } = await renderSettings(fakeServer({ limits: allowance({ newAccountLinks: { max: 1, until } }) }))
    const note = t('usage.newAccountLinks', {
      max: 1,
      date: formatDate(until, { dateStyle: 'medium', timeStyle: 'short' }),
    })
    expect(note).toContain('27')
    expect((await region()).textContent).toContain(note)
    unmount()
    await renderSettings(fakeServer({ limits: allowance() }), '/settings?tab=usage')
    expect((await region()).textContent).not.toContain('27日')
  })

  test('no limit: "no limit" instead of numbers and no bar', async () => {
    const data = allowance({
      plan: 'team',
      items: {
        artifacts: { used: 3, max: 5000, remaining: 4997 },
        attachmentBytes: { used: 0, max: 30 * 1024 * MIB, remaining: 30 * 1024 * MIB },
        publicLinks: { used: 9, max: null, remaining: null },
        members: { used: 4, max: null, remaining: null },
      },
      kinds: orgKindRules({ create: true, publicLink: true }),
    })
    await renderSettings(fakeServer({ limits: data }))
    const usage = await region()
    const rows = within(usage).getAllByRole('listitem')
    expect(rows[1].textContent).toContain('0 B / 30 GiB')
    expect(rows[2].textContent).toContain('上限なし')
    expect(usage.textContent).not.toContain('止まっています')
    expect(usage.textContent).not.toContain('作れない種類')
    expect(usage.textContent).not.toContain('また作れます')
  })

  test('self-host with no limits (source none) shows no usage section; nor does a server without the route', async () => {
    // R1: 使用量のタブごと出ない。そのタブの道でも「自分」が開く。
    await renderSettings(fakeServer({ limits: allowance({ source: 'none', plan: null }) }))
    const nav = screen.getByRole('navigation', { name: '設定の区分' })
    await within(nav).findByRole('link', { name: 'メンバー' })
    await waitFor(() =>
      expect(within(nav).getByRole('link', { name: '自分' }).getAttribute('aria-current')).toBe('page'),
    )
    expect(within(nav).queryByRole('link', { name: '使用量' }) === null).toBe(true)
    expect(screen.queryByRole('region', { name: '使用量' }) === null).toBe(true)
  })

  test('self-host with configured limits says who set them; unreadable settings warn', async () => {
    await renderSettings(
      fakeServer({ limits: allowance({ source: 'config', plan: null, problems: ['LIMIT_MEMBERS'] }) }),
    )
    const usage = await region()
    expect(usage.textContent).toContain('このサーバーの管理者が決めた上限です。')
    expect(within(usage).getByRole('alert').textContent).toContain('作るのを止めています')
    expect(usage.textContent).not.toContain('LIMIT_MEMBERS')
    expect(usage.textContent).toContain('サーバーの管理者に上限を変えてもらってください')
    // プランの文は出ない。
    expect(usage.textContent).not.toContain('プラン:')
    expect(usage.textContent).not.toContain('止まっています')
  })

  test('guests (no org settings) see no usage', async () => {
    await renderSettings(fakeServer({ org: null, limits: allowance() }))
    const nav = screen.getByRole('navigation', { name: '設定の区分' })
    await waitFor(() =>
      expect(within(nav).getByRole('link', { name: '自分' }).getAttribute('aria-current')).toBe('page'),
    )
    expect(within(nav).queryByRole('link', { name: '使用量' }) === null).toBe(true)
    expect(screen.queryByRole('region', { name: '使用量' }) === null).toBe(true)
  })

  test('English', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ org: ORG, limits: allowance() }))
    const usage = await screen.findByRole('region', { name: 'Usage' })
    expect(within(usage).getByText('Plan: free')).toBeTruthy()
    expect(usage.textContent).toContain('Limit reached')
    expect(usage.textContent).toContain('The newest 2 public links are paused')
    expect(usage.textContent).toContain('No public links for: pages')
    setLocale('ja')
  })

  test('bytes are short', () => {
    expect(formatUsageBytes(0)).toBe('0 B')
    expect(formatUsageBytes(1536)).toBe('2 KiB')
    expect(formatUsageBytes(100 * MIB)).toBe('100 MiB')
    expect(formatUsageBytes(10 * 1024 * MIB)).toBe('10 GiB')
  })
})
