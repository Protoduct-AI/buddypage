// 表示名（TV-2）のテスト。サーバーは作り物の fetch（答えの形は packages/api の routes/auth.ts の
// `GET /api/me` と `PUT /api/me/name`）。

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { resetMyNameForTest } from '@/lib/my-name'
import { ProfileSection } from '@/shell/settings/profile'
import { askLaterKey, NameAsk, NameNudge } from './display-name'

type Reply = { status: number; body: unknown }
let calls: { method: string; path: string; body: unknown }[] = []
let replies: Record<string, Reply> = {}
const realFetch = globalThis.fetch

const me = (name: string | null, nameEditable: boolean, id = 'u1'): Reply => ({
  status: 200,
  body: { user: { id, name, email: 'me@example.com', avatarUrl: null, nameEditable } },
})

beforeEach(() => {
  setLocale('ja')
  resetMyNameForTest()
  calls = []
  replies = {}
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

async function show(node: React.ReactNode) {
  await act(async () => {
    render(<>{node}</>)
  })
  await act(async () => {
    await Promise.resolve()
  })
}

const NUDGE = '今は、招待のメールに「ほかの利用者」と出ます。名前を入れると、あなたの名前で届きます。'

describe('表示名（TV-2）', () => {
  test('名前が無く、決められる人には、招待の所に誘いを出す。保存すると、設定の欄も変わり、誘いは消える', async () => {
    replies['GET /api/me'] = me(null, true)
    replies['PUT /api/me/name'] = { status: 200, body: { name: '山田 花子' } }
    await show(
      <>
        <NameNudge />
        <ProfileSection />
      </>,
    )
    expect(await screen.findByText(NUDGE)).toBeTruthy()
    expect(screen.getByRole('heading', { name: '表示名' })).toBeTruthy()
    // /api/me は1回だけ読む（二つの部品が同じ置き場を見る）。
    expect(calls.filter((call) => call.path === '/api/me')).toHaveLength(1)

    const [nudgeInput] = screen.getAllByLabelText('名前') as HTMLInputElement[]
    fireEvent.change(nudgeInput, { target: { value: '  山田  花子 ' } })
    await act(async () => {
      fireEvent.submit(nudgeInput.closest('form') as HTMLFormElement)
    })
    expect(calls.at(-1)).toEqual({ method: 'PUT', path: '/api/me/name', body: { name: '  山田  花子 ' } })
    expect(screen.queryByText(NUDGE)).toBeNull()
    expect((screen.getByLabelText('名前') as HTMLInputElement).value).toBe('山田 花子')
  })

  test('断られたら、理由を出す（リンクやメールアドレスに見える名前）', async () => {
    replies['GET /api/me'] = me(null, true)
    replies['PUT /api/me/name'] = { status: 422, body: { error: 'invalid_name' } }
    await show(<ProfileSection />)
    const input = (await screen.findByLabelText('名前')) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'me@example.com' } })
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement)
    })
    expect((await screen.findByRole('alert')).textContent).toContain('リンクやメールアドレスに見えない名前')
  })

  test('ログインに名前がある人・読めないときは、どちらも出さない。名前を持つ決められる人には、設定だけ出す', async () => {
    replies['GET /api/me'] = me('Hanako', false)
    await show(
      <>
        <NameNudge />
        <ProfileSection />
      </>,
    )
    expect(screen.queryByText(NUDGE)).toBeNull()
    expect(screen.queryByRole('heading', { name: '表示名' })).toBeNull()
    cleanup()

    resetMyNameForTest()
    delete replies['GET /api/me']
    await show(<NameNudge />)
    expect(screen.queryByText(NUDGE)).toBeNull()
    cleanup()

    resetMyNameForTest()
    replies['GET /api/me'] = me('たろう', true)
    await show(
      <>
        <NameNudge />
        <ProfileSection />
      </>,
    )
    expect(screen.queryByText(NUDGE)).toBeNull()
    expect((screen.getByLabelText('名前') as HTMLInputElement).value).toBe('たろう')
  })
})

function clearLater() {
  for (const id of ['u1', 'u2']) localStorage.removeItem(askLaterKey(id))
}

describe('登録の後に名前を聞く（TV-2）', () => {
  test('名前が無く決められる人には一覧の上で聞く。「あとで」で閉じ、焦点は見出しへ。この人には次も出さないが、同じブラウザーの別の人には出す', async () => {
    clearLater()
    replies['GET /api/me'] = me(null, true)
    await show(
      <main>
        <h1>一覧</h1>
        <NameAsk />
      </main>,
    )
    expect(await screen.findByRole('heading', { name: 'お名前を教えてください' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'あとで' }))
    })
    expect(screen.queryByRole('heading', { name: 'お名前を教えてください' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '一覧' }))
    cleanup()
    await show(<NameAsk />)
    expect(screen.queryByRole('heading', { name: 'お名前を教えてください' })).toBeNull()
    cleanup()

    // 同じブラウザーの別のアカウント。
    resetMyNameForTest()
    replies['GET /api/me'] = me(null, true, 'u2')
    await show(<NameAsk />)
    expect(await screen.findByRole('heading', { name: 'お名前を教えてください' })).toBeTruthy()
    clearLater()
  })

  test('保存すると消える。ログインに名前がある人には出さない', async () => {
    clearLater()
    replies['GET /api/me'] = me(null, true)
    replies['PUT /api/me/name'] = { status: 200, body: { name: '山田 花子' } }
    await show(
      <main>
        <h1>一覧</h1>
        <NameAsk />
      </main>,
    )
    const input = (await screen.findByLabelText('名前')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '山田 花子' } })
    await act(async () => {
      fireEvent.submit(input.closest('form') as HTMLFormElement)
    })
    expect(screen.queryByRole('heading', { name: 'お名前を教えてください' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '一覧' }))
    cleanup()

    resetMyNameForTest()
    replies['GET /api/me'] = me('Hanako', false)
    await show(<NameAsk />)
    expect(screen.queryByRole('heading', { name: 'お名前を教えてください' })).toBeNull()
  })
})
