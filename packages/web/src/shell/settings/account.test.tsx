// 設定の画面の「アカウント」（TK-5）: 退会の確かめの窓。消えるもの・残るもの・自分だけがオーナーの組織・断る理由、
// 申し込んだらログアウト。クラウド版だけ。日本語と英語。中身は架空の例。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import { setLocale } from '@/i18n'
import { resetCurrentOrg } from '@/lib/current-org'
import type { DeletionPreview } from './api'
import { AccountSection } from './account'

const PREVIEW: DeletionPreview = {
  state: 'none',
  graceDays: 30,
  soleOwnedOrgs: [{ id: 'T1', name: '営業チーム', others: 2, items: 5 }],
  personalItems: 12,
  ownedElsewhere: 3,
  keys: 1,
  agents: 2,
  blockers: [],
  retained: ['audit_ids', 'billing_records'],
}

interface Call {
  method: string
  path: string
  body: unknown
}

function serve(preview: DeletionPreview, post: { status: number; body: unknown } = { status: 200, body: {} }) {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (path === '/api/account/deletion' && method === 'GET') return Response.json(preview)
    if (path === '/api/account/deletion' && method === 'POST') return Response.json(post.body, { status: post.status })
    return Response.json({ error: 'not_found' }, { status: 404 })
  }) as typeof fetch
  return calls
}

const press = async (run: () => void) => {
  await act(async () => {
    run()
  })
}

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  resetCurrentOrg({ orgs: [{ id: 'P', name: '私', kind: 'personal', role: 'owner' }], currentOrgId: 'P', teams: true })
})
afterEach(() => {
  resetCurrentOrg()
  setLocale('ja')
})

async function openDialog(signOut: () => void = () => {}) {
  render(<AccountSection signOut={signOut} />)
  await press(() => fireEvent.click(screen.getByRole('button', { name: '退会する' })))
  const dialog = await screen.findByRole('dialog', { name: '退会しますか' })
  await within(dialog).findByText('消えるもの')
  return dialog
}

describe('アカウント（設定。TK-5）', () => {
  test('窓に、消えるもの・移るもの・残るもの（コメント・監査の ID・請求の記録）を出す', async () => {
    serve(PREVIEW)
    const dialog = await openDialog()
    expect(dialog.textContent).toContain('個人の場所の文書など 12 件')
    expect(dialog.textContent).toContain('API キー 1 本と、つないだエージェント 2 件')
    expect(dialog.textContent).toContain('文書など 3 件は、その組織のオーナー')
    expect(dialog.textContent).toContain('「退会した人」として残ります')
    expect(dialog.textContent).toContain('監査の記録には、あなたの ID だけが残ります')
    expect(dialog.textContent).toContain('請求の記録は')
    expect(dialog.textContent).toContain('規約への同意の記録')
    expect(dialog.textContent).toContain('30 日のあいだは、ログインして取り消せます')
  })

  test('組織を全部選び、「理解しました」に印を付けるまで押せない。申し込むと選んだ組織を送り、ログアウトする', async () => {
    const calls = serve(PREVIEW, { status: 200, body: { state: 'pending', requestedAt: 1, purgeAt: 2 } })
    let signedOut = 0
    const dialog = await openDialog(() => {
      signedOut++
    })
    const confirm = within(dialog).getByRole('button', { name: '退会を申し込む' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    await press(() =>
      fireEvent.click(within(dialog).getByRole('checkbox', { name: /30 日の後に、元に戻せない形で消える/ })),
    )
    // 組織をまだ選んでいない。
    expect(confirm.disabled).toBe(true)
    const group = within(dialog).getByRole('group', { name: '自分だけがオーナーのチームの組織' })
    await press(() => fireEvent.click(within(group).getByRole('checkbox', { name: /「営業チーム」を組織ごと消す/ })))
    expect(confirm.disabled).toBe(false)
    await press(() => fireEvent.click(confirm))
    await waitFor(() => expect(signedOut).toBe(1))
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ deleteOrgIds: ['T1'] })
  })

  test('有料のプランが残っていると、理由だけを出して、申し込むボタンを出さない', async () => {
    serve({ ...PREVIEW, soleOwnedOrgs: [], blockers: ['subscription_active'] })
    const dialog = await openDialog()
    expect(within(dialog).getByRole('alert').textContent).toContain('有料のプランが残っている組織があります')
    expect(within(dialog).queryByRole('button', { name: '退会を申し込む' })).toBeNull()
  })

  test('サーバーが断ったら、窓の中に理由を出し、ログアウトしない', async () => {
    serve({ ...PREVIEW, soleOwnedOrgs: [] }, { status: 409, body: { error: 'owned_orgs_unresolved', orgs: [] } })
    let signedOut = 0
    const dialog = await openDialog(() => {
      signedOut++
    })
    await press(() => fireEvent.click(within(dialog).getByRole('checkbox')))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '退会を申し込む' })))
    await within(dialog).findByText(/自分だけがオーナーのチームの組織が増えました/)
    expect(signedOut).toBe(0)
  })

  test('セルフホスト（teams が無い）では、区切りごと出さない', () => {
    resetCurrentOrg({ orgs: [], currentOrgId: null, teams: false })
    const { container } = render(<AccountSection />)
    expect(container.textContent).toBe('')
  })

  test('英語', async () => {
    setLocale('en')
    serve(PREVIEW)
    render(<AccountSection />)
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'Delete account' })))
    const dialog = await screen.findByRole('dialog', { name: 'Delete your account?' })
    await within(dialog).findByText('What is erased')
    expect(dialog.textContent).toContain('shown as from a deleted account')
    expect(within(dialog).getByRole('button', { name: 'Delete my account' })).toBeTruthy()
  })
})
