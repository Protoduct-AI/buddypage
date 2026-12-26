// プランと支払い（TK-3。SPEC v08 の 7.3）。使用量の区切りの中。課金の口が無い（OSS 版）・見られない人には出さない。
// 送り先の URL はサーバーの答えだけ。帰り道の印は知らせだけで、プランを変えない。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { type OrgAllowance, orgKindRules } from '@app/shared'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { setLocale } from '@/i18n'
import type { BillingView } from './api'
import { BillingPanel, billingNav } from './billing'
import { fakeServer, openSettingsTab, renderSettings } from './testing'

const went: string[] = []
const realGo = billingNav.go
beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  went.length = 0
  billingNav.go = (url: string) => {
    went.push(url)
  }
})
afterEach(() => {
  billingNav.go = realGo
})

function allowance(plan = 'free'): OrgAllowance {
  return {
    orgId: 'org-1',
    source: 'plan',
    plan,
    items: {
      artifacts: { used: 1, max: 30, remaining: 29 },
      attachmentBytes: { used: 0, max: 100, remaining: 100 },
      publicLinks: { used: 0, max: 3, remaining: 3 },
      members: { used: 1, max: 1, remaining: 0 },
    },
    fileMaxBytes: null,
    kinds: orgKindRules({ create: true, publicLink: true }),
    problems: [],
  }
}

function billing(fields: Partial<BillingView> = {}): BillingView {
  return {
    configured: true,
    plan: null,
    status: null,
    cancelAtPeriodEnd: false,
    periodEnd: null,
    hasAccount: false,
    plans: ['personal', 'team'],
    canManage: true,
    ...fields,
  }
}

const box = () => screen.findByRole('region', { name: 'プランと支払い' })

describe('settings > usage > plan and billing (TK-3)', () => {
  beforeEach(() => openSettingsTab('usage'))
  test('free, owner: one black button per paid plan; pressing it goes to the URL the server made', async () => {
    const server = fakeServer({ limits: allowance(), billing: billing() })
    await renderSettings(server)
    const region = await box()
    expect(region.textContent).toContain('カードの情報は、このサービスを通りません')
    const buttons = within(region).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['personalにする', 'teamにする'])
    fireEvent.click(buttons[1] as HTMLElement)
    await waitFor(() => expect(went).toEqual(['https://pay.example/checkout/team']))
    const post = server.calls.find((c) => c.path === '/api/org/billing/checkout')
    // 画面の言語も送る（外の支払いの画面の言語。SPEC_i18n_v01 の A9）。
    expect(post?.body).toEqual({ orgId: 'org-1', plan: 'team', locale: 'ja' })
    // 請求の画面は、相手が無いうちは出さない。
    expect(within(region).queryByRole('button', { name: '支払いと請求書' })).toBeNull()
  })

  test('subscribed: no upgrade buttons, "Payment and invoices" opens the portal; renewal date shown', async () => {
    const server = fakeServer({
      limits: allowance('personal'),
      billing: billing({ plan: 'personal', status: 'active', hasAccount: true, periodEnd: Date.UTC(2026, 11, 29) }),
    })
    await renderSettings(server)
    const region = await box()
    expect(within(region).queryByRole('button', { name: /にする/ })).toBeNull()
    expect(region.textContent).toContain('次の更新は 2026年12月29日 です。')
    fireEvent.click(within(region).getByRole('button', { name: '支払いと請求書' }))
    await waitFor(() => expect(went).toEqual(['https://pay.example/portal']))
    expect(server.calls.find((c) => c.path === '/api/org/billing/portal')?.body).toEqual({
      orgId: 'org-1',
      locale: 'ja',
    })
  })

  test('payment failed (past_due): a warning in words; canceled at period end: the end date', async () => {
    await renderSettings(
      fakeServer({
        limits: allowance('team'),
        billing: billing({
          plan: 'team',
          status: 'past_due',
          hasAccount: true,
          cancelAtPeriodEnd: true,
          periodEnd: Date.UTC(2026, 11, 1),
        }),
      }),
    )
    const region = await box()
    expect(within(region).getByRole('alert').textContent).toContain('支払いに失敗しました')
    expect(region.textContent).toContain('2026年12月1日 に解約されます')
  })

  test('the note before a downgrade: only for an owner with a subscription, and only when the deployment gives one', () => {
    const active = billing({ plan: 'team', status: 'active', hasAccount: true })
    const show = (data: BillingView, downgradeNote: string | null) => {
      const view = render(
        <MemoryRouter>
          <BillingPanel
            orgId="org-1"
            data={data}
            planLabel={(plan) => plan}
            downgradeNote={downgradeNote}
            onRefresh={() => {}}
          />
        </MemoryRouter>,
      )
      const text = view.queryByTestId('downgrade-note')?.textContent ?? null
      view.unmount()
      return text
    }
    expect(show(active, '共有が止まります。')).toBe('共有が止まります。')
    expect(show(active, null)).toBeNull()
    expect(show({ ...active, canManage: false }, '共有が止まります。')).toBeNull()
    expect(show(billing(), '共有が止まります。')).toBeNull()
  })

  test('not the owner: no buttons, a sentence instead', async () => {
    await renderSettings(fakeServer({ limits: allowance(), billing: billing({ canManage: false }) }))
    const region = await box()
    expect(within(region).queryAllByRole('button')).toHaveLength(0)
    expect(region.textContent).toContain('owner だけができます')
  })

  test('not configured: no buttons', async () => {
    await renderSettings(
      fakeServer({ limits: allowance(), billing: billing({ configured: false, canManage: false, plans: [] }) }),
    )
    const region = await box()
    expect(within(region).queryAllByRole('button')).toHaveLength(0)
    expect(region.textContent).toContain('まだ申し込めません')
  })

  test('no billing address (OSS) → nothing; the usage still shows', async () => {
    await renderSettings(fakeServer({ limits: allowance() }))
    await screen.findByRole('region', { name: '使用量' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'プランと支払い' })).toBeNull())
    expect(screen.queryByText('プランと支払いを読み込めませんでした')).toBeNull()
  })

  test('coming back with ?billing=done shows a note only (the plan is whatever the server says)', async () => {
    await renderSettings(fakeServer({ limits: allowance(), billing: billing() }), '/settings?billing=done#usage')
    const region = await box()
    expect(within(region).getAllByRole('status')[0]?.textContent).toContain('お申し込みを受け付けました')
    expect(within(region).getByRole('button', { name: 'personalにする' })).toBeTruthy()
    expect(within(region).getByRole('button', { name: '最新にする' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: '使用量' })).getByText('プラン: free')).toBeTruthy()
  })

  test('a refusal (409) says to use the billing page; the page is not left', async () => {
    const server = fakeServer({ limits: allowance(), billing: billing() })
    server.store.failNext = { status: 409, error: 'already_subscribed' }
    await renderSettings(server)
    const region = await box()
    fireEvent.click(within(region).getAllByRole('button')[0] as HTMLElement)
    await waitFor(() => expect(within(region).getByRole('alert').textContent).toContain('もう契約があります'))
    expect(went).toEqual([])
  })

  test('a plan assigned by the operator: no checkout buttons (even if plans are listed), a line that nothing is to be paid', async () => {
    const server = fakeServer({
      limits: allowance('personal'),
      billing: billing({ assigned: true, plans: ['personal', 'team'] }),
    })
    await renderSettings(server)
    const region = await box()
    expect(region.textContent).toContain('運営が割り当てたプランです（お支払いは要りません）。')
    expect(within(region).queryByRole('button', { name: /にする/ })).toBeNull()
    expect(within(region).queryAllByRole('button')).toHaveLength(0)
    // 申し込みを勧める文も出さない。
    expect(region.textContent).not.toContain('カードの情報は、このサービスを通りません')
    expect(within(screen.getByRole('region', { name: '使用量' })).getByText('プラン: personal')).toBeTruthy()
    expect(server.calls.some((c) => c.path === '/api/org/billing/checkout')).toBe(false)
  })

  test('assigned on top of an old subscription: the line, and "Payment and invoices" stays (to cancel); still no checkout button', async () => {
    const server = fakeServer({
      limits: allowance('team'),
      billing: billing({ assigned: true, plan: 'personal', status: 'active', hasAccount: true, plans: [] }),
    })
    await renderSettings(server)
    const region = await box()
    expect(region.textContent).toContain('運営が割り当てたプランです')
    expect(within(region).queryByRole('button', { name: /にする/ })).toBeNull()
    fireEvent.click(within(region).getByRole('button', { name: '支払いと請求書' }))
    await waitFor(() => expect(went).toEqual(['https://pay.example/portal']))
  })

  test('assigned, an old subscription has ended (account kept): "Payment and invoices" only, no checkout button', async () => {
    await renderSettings(
      fakeServer({ limits: allowance('personal'), billing: billing({ assigned: true, hasAccount: true }) }),
    )
    const region = await box()
    expect(region.textContent).toContain('運営が割り当てたプランです')
    expect(
      within(region)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['支払いと請求書'])
  })

  test('assigned, seen by an admin: the line only', async () => {
    await renderSettings(
      fakeServer({ limits: allowance('team'), billing: billing({ assigned: true, canManage: false }) }),
    )
    const region = await box()
    expect(region.textContent).toContain('運営が割り当てたプランです')
    expect(within(region).queryAllByRole('button')).toHaveLength(0)
    // 申し込めない理由の文（owner だけ・まだ申し込めない）は出さない（払うものが無い）。
    expect(region.textContent).not.toContain('owner だけができます')
  })

  test('assigned on a deployment without billing settings: the line, not "cannot buy yet"', async () => {
    await renderSettings(
      fakeServer({
        limits: allowance('team'),
        billing: billing({ assigned: true, configured: false, canManage: false, plans: [] }),
      }),
    )
    const region = await box()
    expect(region.textContent).toContain('運営が割り当てたプランです')
    expect(region.textContent).not.toContain('まだ申し込めません')
  })

  test('the server refuses a checkout with plan_assigned (assigned meanwhile): the alert says nothing is to be paid', async () => {
    const server = fakeServer({ limits: allowance(), billing: billing() })
    server.store.failNext = { status: 409, error: 'plan_assigned' }
    await renderSettings(server)
    const region = await box()
    fireEvent.click(within(region).getAllByRole('button')[0] as HTMLElement)
    await waitFor(() => expect(within(region).getByRole('alert').textContent).toContain('お支払いは要りません'))
    expect(went).toEqual([])
  })

  test('plan_assigned on checkout: the summary is read again, so the stale buttons and the upsell go away; the alert stays', async () => {
    const view = billing()
    const server = fakeServer({ limits: allowance(), billing: view })
    server.store.failNext = { status: 409, error: 'plan_assigned' }
    await renderSettings(server)
    const region = await box()
    const reads = () => server.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/org/billing?')).length
    const before = reads()
    // 画面を開いた後に、運営が割り当てた。
    Object.assign(view, { assigned: true, plans: [] })
    fireEvent.click(within(region).getByRole('button', { name: 'personalにする' }))
    await waitFor(() => expect(within(region).queryByRole('button', { name: /にする/ })).toBeNull())
    expect(reads()).toBe(before + 1)
    expect(within(region).getByRole('alert').textContent).toContain('お支払いは要りません')
    expect(region.textContent).not.toContain('カードの情報は、このサービスを通りません')
    expect(went).toEqual([])
  })

  test('English: the assigned line', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ limits: allowance('personal'), billing: billing({ assigned: true }) }))
    const region = await screen.findByRole('region', { name: 'Plan and billing' })
    expect(region.textContent).toContain('This plan was assigned by the operator of this service (no payment needed).')
    expect(within(region).queryByRole('button', { name: /Switch to/ })).toBeNull()
  })

  test('English', async () => {
    setLocale('en')
    const server = fakeServer({ limits: allowance(), billing: billing({ hasAccount: true }) })
    await renderSettings(server)
    const region = await screen.findByRole('region', { name: 'Plan and billing' })
    expect(within(region).getByRole('button', { name: 'Payment and invoices' })).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Switch to personal' })).toBeTruthy()
    fireEvent.click(within(region).getByRole('button', { name: 'Switch to personal' }))
    await waitFor(() => expect(went.length).toBe(1))
    expect(server.calls.find((c) => c.path === '/api/org/billing/checkout')?.body).toEqual({
      orgId: 'org-1',
      plan: 'personal',
      locale: 'en',
    })
  })
})
