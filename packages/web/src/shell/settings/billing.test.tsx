// プランと支払い（TK-3。SPEC v08 の 7.3）。使用量の区切りの中。課金の口が無い（OSS 版）・見られない人には出さない。
// 送り先の URL はサーバーの答えだけ。帰り道の印は知らせだけで、プランを変えない。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { type OrgAllowance, orgKindRules } from '@app/shared'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import type { BillingView } from './api'
import { billingNav } from './billing'
import { fakeServer, renderSettings } from './testing'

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
    expect(post?.body).toEqual({ orgId: 'org-1', plan: 'team' })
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

  test('English', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ limits: allowance(), billing: billing({ hasAccount: true }) }))
    const region = await screen.findByRole('region', { name: 'Plan and billing' })
    expect(within(region).getByRole('button', { name: 'Payment and invoices' })).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Switch to personal' })).toBeTruthy()
  })
})
