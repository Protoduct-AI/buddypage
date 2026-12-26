// 招待を受ける画面（TM-2）のテスト。サーバーは作り物の fetch（答えの形は packages/api の routes/invitations.ts）。

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { setLocale } from '@/i18n'
import { press, unnamedButtons } from '@/shell/list/testing'
import type { InvitationItem } from './api'
import { InviteScreen } from './index'

type Reply = { status: number; body: unknown }
let calls: { method: string; path: string; body: unknown }[] = []
let replies: Record<string, Reply> = {}
const realFetch = globalThis.fetch

const item = (fields: Partial<InvitationItem> = {}): InvitationItem => ({
  id: 'inv1',
  kind: 'artifact',
  role: 'editor',
  state: 'pending',
  invitedBy: { id: 'u-ume', name: 'うめ' },
  createdAt: '2026-11-28T00:00:00.000Z',
  expiresAt: '2026-12-12T00:00:00.000Z',
  ...fields,
})

beforeEach(() => {
  setLocale('ja')
  calls = []
  replies = { 'GET /api/invitations/mine': { status: 200, body: { items: [], emailVerified: true } } }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const reply = replies[`${method} ${path}`] ?? { status: 500, body: { error: 'unexpected' } }
    return Response.json(reply.body, { status: reply.status })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

const TOKEN = 'Abc_def-0123456789abcdefghijklmnopqrstuvwxy'

async function show(hash: string, onSwitchAccount?: () => Promise<void> | void) {
  await act(async () => {
    render(
      <MemoryRouter>
        <InviteScreen hash={hash} onSwitchAccount={onSwitchAccount} />
      </MemoryRouter>,
    )
  })
}

describe('招待を受ける画面', () => {
  test('印を本文で送って確かめ、だれから・何に・役割を出す。受けると「開く」', async () => {
    replies['POST /api/invitations/open'] = {
      status: 200,
      body: {
        invitation: item(),
        target: { type: 'artifact', artifactId: 'd1', artifactKind: 'doc', title: '来期の計画' },
      },
    }
    replies['POST /api/invitations/accept'] = {
      status: 200,
      body: {
        accepted: true,
        again: false,
        target: { type: 'artifact', artifactId: 'd1', artifactKind: 'doc', title: '来期の計画' },
      },
    }
    await show(`#${TOKEN}`)
    expect(await screen.findByText('うめ さんから、「来期の計画」に招待されています。')).toBeTruthy()
    expect(screen.getByText('あなたの役割: 編集できる')).toBeTruthy()
    // 印は道（URL）に載せず、本文で送る。
    const open = calls.find((c) => c.path === '/api/invitations/open')
    expect(open?.body).toEqual({ token: TOKEN })
    expect(calls.every((c) => !c.path.includes(TOKEN))).toBe(true)
    await press(() => fireEvent.click(screen.getByRole('button', { name: '招待を受ける' })))
    expect(await screen.findByRole('heading', { level: 1, name: '招待を受けました。' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '開く' }).getAttribute('href')).toBe('/d/d1')
    expect(unnamedButtons(document.body)).toEqual([])
  })

  test('別のメールの人には、理由だけを出す（中身は出さない）', async () => {
    replies['POST /api/invitations/open'] = { status: 403, body: { error: 'invite_other_email' } }
    await show(`#${TOKEN}`)
    expect((await screen.findByRole('alert')).textContent).toContain('この招待は、別のメールアドレスあてです')
    expect(screen.queryByRole('button', { name: '招待を受ける' })).toBeNull()
  })

  for (const [error, text] of [
    ['invite_expired', '期限が切れました'],
    ['invite_revoked', '取り消されました'],
    ['invite_used', 'もう使われています'],
    ['invite_inviter_lost', '招いた人が、もう招けなくなりました'],
    ['invite_not_found', '見つかりません'],
  ] as const) {
    test(`断り（${error}）の理由を出す`, async () => {
      replies['POST /api/invitations/open'] = { status: 410, body: { error } }
      await show(`#${TOKEN}`)
      expect((await screen.findByRole('alert')).textContent).toContain(text)
    })
  }

  test('印が無ければ、そう書く。自分あての招待は一覧から受けられる（組織への招待）', async () => {
    replies['GET /api/invitations/mine'] = {
      status: 200,
      body: { items: [item({ id: 'inv2', kind: 'org', role: 'admin' })], emailVerified: true },
    }
    replies['POST /api/invitations/accept'] = {
      status: 200,
      body: { accepted: true, again: false, target: { type: 'org', orgId: 'o1', name: 'チーム' } },
    }
    await show('')
    expect(screen.getByText(/このリンクには招待の印がありません/)).toBeTruthy()
    expect(await screen.findByText('組織 · 管理者')).toBeTruthy()
    await press(() => fireEvent.click(screen.getByRole('button', { name: '招待を受ける' })))
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ id: 'inv2' })
    expect(await screen.findByRole('heading', { level: 1, name: '招待を受けました。' })).toBeTruthy()
  })

  test('ログインのメールが確かめられていないときは、そう書く', async () => {
    replies['GET /api/invitations/mine'] = { status: 200, body: { items: [], emailVerified: false } }
    await show('')
    expect(await screen.findByText(/確かめられていないため、招待を受けられません/)).toBeTruthy()
  })

  // TV-1（12/9 本番の通し試験のつまずき4・5）。
  test('別のメールあて・確かめていないメールのときは「別のアカウントでログイン」を出す（ほかの断りでは出さない）', async () => {
    let switched = 0
    replies['POST /api/invitations/open'] = { status: 403, body: { error: 'invite_other_email' } }
    replies['GET /api/me'] = {
      status: 200,
      body: { user: { id: 'u1', name: null, email: 'me@example.com', avatarUrl: null } },
    }
    await show(`#${TOKEN}`, () => {
      switched++
    })
    await screen.findByRole('alert')
    await press(() => fireEvent.click(screen.getByRole('button', { name: '別のアカウントでログイン' })))
    expect(switched).toBe(1)
    // 1d: 今どのメールで入っているかを出す。
    expect(screen.getByText('今は me@example.com でログインしています。')).toBeTruthy()
    expect(screen.getByRole('link', { name: '一覧へ' })).toBeTruthy()
    cleanup()

    replies['POST /api/invitations/open'] = { status: 403, body: { error: 'invite_email_unverified' } }
    await show(`#${TOKEN}`, () => {})
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: '別のアカウントでログイン' })).toBeTruthy()
    cleanup()

    replies['POST /api/invitations/open'] = { status: 410, body: { error: 'invite_expired' } }
    await show(`#${TOKEN}`, () => {})
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: '別のアカウントでログイン' })).toBeNull()
    expect(screen.queryByText(/でログインしています/)).toBeNull()
  })

  test('上に招待を出しているとき、ほかの招待が無ければ「あなたあての招待はありません」の枠を出さない', async () => {
    replies['POST /api/invitations/open'] = {
      status: 200,
      body: {
        invitation: item(),
        target: { type: 'artifact', artifactId: 'd1', artifactKind: 'doc', title: '来期の計画' },
      },
    }
    replies['GET /api/invitations/mine'] = { status: 200, body: { items: [item()], emailVerified: true } }
    await show(`#${TOKEN}`)
    expect(await screen.findByText('うめ さんから、「来期の計画」に招待されています。')).toBeTruthy()
    expect(screen.queryByText('あなたあての招待はありません。')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'あなたあての招待' })).toBeNull()
    cleanup()

    // ほかの招待があれば、枠を出す。
    replies['GET /api/invitations/mine'] = {
      status: 200,
      body: { items: [item(), item({ id: 'inv9', kind: 'org' })], emailVerified: true },
    }
    await show(`#${TOKEN}`)
    expect(await screen.findByRole('heading', { name: 'あなたあての招待' })).toBeTruthy()
    expect(screen.getByText('組織 · 編集できる')).toBeTruthy()
  })
})
