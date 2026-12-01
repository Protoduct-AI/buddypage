// アプリの中の知らせ（T2b-1）の画面のテスト。サーバーは作り物の fetch（答えの形は packages/api の routes/notifications.ts）。
// 判定の言葉: 左のメニューに印（読んでいない数）。開くと一覧（種類・題・時刻だけ。中身は無い）。押すと既読にして、
// 元の画面へ行く。すべて既読にできる。読めなければそう伝えて読み直せる。キーボードの通しは e2e/notifications.spec.ts。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { fakeServer, press, renderShell, unnamedButtons } from '@/shell/list/testing'
import type { Notice } from './api'
import { noticeHref } from './api'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const notice = (fields: Partial<Notice> = {}): Notice => ({
  id: 'n1',
  type: 'question.asked',
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  read: false,
  done: false,
  artifact: { id: 'doc1', kind: 'doc', title: '来期の計画' },
  approvalId: null,
  ...fields,
})

/** 一覧の作り物の上に、知らせの経路を足す。 */
function noticeServer(start: { items?: Notice[]; fail?: number } = {}) {
  const base = fakeServer()
  const store = { items: start.items ?? [], fail: start.fail ?? 0 }
  const unread = () => store.items.filter((n) => !n.read).length
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    const path = url.pathname
    if (!path.startsWith('/api/notifications')) return base.fetcher(input, init)
    base.calls.push({ method, path, body: undefined, idempotencyKey: null })
    if (store.fail) return Response.json({ error: 'failed' }, { status: store.fail })
    if (path === '/api/notifications' && method === 'GET')
      return Response.json({ items: store.items, unread: unread() })
    if (path === '/api/notifications/count') return Response.json({ unread: unread() })
    if (path === '/api/notifications/read-all' && method === 'POST') {
      store.items = store.items.map((n) => ({ ...n, read: true }))
      return Response.json({ ok: true })
    }
    const one = /^\/api\/notifications\/([^/]+)\/read$/.exec(path)
    if (one && method === 'POST') {
      const found = store.items.find((n) => n.id === decodeURIComponent(one[1] as string))
      if (!found) return Response.json({ error: 'not_found' }, { status: 404 })
      found.read = true
      return Response.json({ ok: true })
    }
    return Response.json({ error: 'unknown' }, { status: 404 })
  }) as typeof fetch
  return { ...base, fetcher, notices: store }
}

const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0] as HTMLElement
const bell = () => within(nav()).getByRole('button', { name: /^お知らせ/ })

describe('左のメニューの「お知らせ」', () => {
  test('読んでいない数を印に出し、ボタンの名前でも伝える（0 なら印は無い）', async () => {
    const server = noticeServer({
      items: [notice({ id: 'n1' }), notice({ id: 'n2' }), notice({ id: 'n3', read: true })],
    })
    await renderShell(server)
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('お知らせ（未読 2 件）'))
    expect(bell().querySelector('[data-slot="notice-count"]')?.textContent).toBe('2')
    expect(unnamedButtons(nav())).toEqual([])

    const none = noticeServer({ items: [notice({ read: true })] })
    await renderShell(none)
    await waitFor(() => expect(none.calls.some((c) => c.path === '/api/notifications/count')).toBe(true))
    const buttons = screen.getAllByRole('button', { name: 'お知らせ' })
    expect(buttons.length).toBeGreaterThan(0)
    for (const b of buttons) expect(b.querySelector('[data-slot="notice-count"]')).toBeNull()
  })

  test('開くと一覧: 種類・題・時刻・済み。中身は出さない。未読は読み上げでも分かる', async () => {
    const server = noticeServer({
      items: [
        notice({ id: 'n1', type: 'approval.requested', approvalId: 'ap1' }),
        notice({ id: 'n2', type: 'agent.replied', artifact: { id: 'b1', kind: 'board', title: '' } }),
        notice({ id: 'n3', type: 'question.asked', read: true, done: true }),
      ],
    })
    await renderShell(server)
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('お知らせ（未読 2 件）'))
    await press(() => fireEvent.click(bell()))
    const list = await screen.findByRole('list', { name: 'お知らせ' })
    const links = within(list).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/approvals/ap1', '/b/b1', '/d/doc1'])
    expect(links[0]?.textContent).toContain('未読: 承認を頼まれました')
    expect(links[0]?.textContent).toContain('来期の計画')
    expect(links[1]?.textContent).toContain('エージェントが返信しました')
    expect(links[1]?.textContent).toContain('無題のボード')
    expect(links[2]?.textContent).toContain('エージェントが質問しています')
    expect(links[2]?.textContent).toContain('済み')
    expect(links[2]?.textContent).not.toContain('未読')
    // 時刻は lib/time.ts の timeAgo（ブラウザーの言葉で出る）。
    expect(links[2]?.textContent).toMatch(/5 minutes ago|5 分前/)
  })

  test('コメントの知らせ（TM-3）: 新しいコメント・返信の言葉で出る。開く先は文書', async () => {
    const server = noticeServer({
      items: [
        notice({ id: 'ct-t1', type: 'comment.thread', threadId: 't1' }),
        notice({ id: 'cr-t2', type: 'comment.reply', threadId: 't2', read: true }),
      ],
    })
    await renderShell(server)
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('お知らせ（未読 1 件）'))
    await press(() => fireEvent.click(bell()))
    const list = await screen.findByRole('list', { name: 'お知らせ' })
    const links = within(list).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/d/doc1', '/d/doc1'])
    expect(links[0]?.textContent).toContain('未読: 新しいコメントがありました')
    expect(links[1]?.textContent).toContain('コメントに返信がありました')
  })

  test('押すと既読にして、元の画面へ行く（文書）', async () => {
    const server = noticeServer({ items: [notice({ id: 'n1' })] })
    const { router } = await renderShell(server)
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('お知らせ（未読 1 件）'))
    await press(() => fireEvent.click(bell()))
    const list = await screen.findByRole('list', { name: 'お知らせ' })
    await press(() => fireEvent.click(within(list).getByRole('link')))
    expect(router.state.location.pathname).toBe('/d/doc1')
    await waitFor(() =>
      expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/notifications/n1/read')).toBe(true),
    )
    expect(server.notices.items[0]?.read).toBe(true)
  })

  test('すべて既読にすると、印が消え、ボタンは押せなくなる', async () => {
    const server = noticeServer({ items: [notice({ id: 'n1' }), notice({ id: 'n2' })] })
    await renderShell(server)
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('お知らせ（未読 2 件）'))
    await press(() => fireEvent.click(bell()))
    const readAll = await screen.findByRole('button', { name: 'すべて既読にする' })
    await screen.findByRole('list', { name: 'お知らせ' })
    await press(() => fireEvent.click(readAll))
    await waitFor(() => expect(bell().getAttribute('aria-label')).toBe('お知らせ'))
    expect((screen.getByRole('button', { name: 'すべて既読にする' }) as HTMLButtonElement).disabled).toBe(true)
    expect(server.calls.filter((c) => c.path === '/api/notifications/read-all')).toHaveLength(1)
    expect(await screen.findByText('すべて既読にしました')).toBeTruthy()
  })

  test('無いときは「お知らせはありません」。読めないときはそう伝えて、読み直せる', async () => {
    const server = noticeServer({ items: [] })
    await renderShell(server)
    await press(() => fireEvent.click(bell()))
    expect(await screen.findByText('お知らせはありません')).toBeTruthy()
    await press(() => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByText('お知らせはありません')).toBeNull())

    server.notices.fail = 503
    await press(() => fireEvent.click(bell()))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('お知らせを読めませんでした。')
    server.notices.fail = 0
    server.notices.items = [notice({ id: 'n9' })]
    await press(() => fireEvent.click(within(alert).getByRole('button', { name: 'もう一度読む' })))
    expect(await screen.findByRole('list', { name: 'お知らせ' })).toBeTruthy()
  })

  test('Esc で閉じると、焦点は「お知らせ」のボタンに戻る', async () => {
    const server = noticeServer({ items: [notice()] })
    await renderShell(server)
    const trigger = bell()
    trigger.focus()
    await press(() => fireEvent.click(trigger))
    await screen.findByRole('list', { name: 'お知らせ' })
    await press(() => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('list', { name: 'お知らせ' })).toBeNull())
    expect(document.activeElement).toBe(bell())
  })
})

describe('開く先', () => {
  test('承認は承認の画面、ボードは /b、ページは /p、ほかは /d。ID は道に合う形にする', () => {
    expect(noticeHref(notice({ type: 'approval.requested', approvalId: 'a/b' }))).toBe('/approvals/a%2Fb')
    expect(noticeHref(notice({ type: 'approval.requested', approvalId: null }))).toBe('/d/doc1')
    expect(noticeHref(notice({ artifact: { id: 'x', kind: 'board', title: '' } }))).toBe('/b/x')
    // ページは、画面ができた（TP-4）ので /p。
    expect(noticeHref(notice({ artifact: { id: 'x', kind: 'page', title: '' } }))).toBe('/p/x')
  })
})
