import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale, t } from '@/i18n'
import type { TrashItem } from '@/shell/list/api'
import { fakeServer, press, renderShell, unnamedButtons } from '@/shell/list/testing'
import { daysLeft } from './index'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const DAY = 86_400_000
function trashed(fields: Partial<TrashItem> & { left: number }): TrashItem {
  const { left, ...rest } = fields
  return {
    id: rest.id ?? `t${left}`,
    orgId: 'org',
    kind: 'doc',
    title: `消した ${left}`,
    deletedAt: new Date(Date.now() - (30 - left) * DAY).toISOString(),
    purgeAt: new Date(Date.now() + left * DAY - 60_000).toISOString(),
    ...rest,
  }
}

describe('ごみ箱', () => {
  test('戻せる残りの日数を出す。3日を切ると「まもなく」の札も付ける（色だけにしない）', async () => {
    await renderShell(
      fakeServer({
        trash: [
          trashed({ id: 'a', left: 20, title: 'まだ先' }),
          trashed({ id: 'b', left: 2, title: 'もうすぐ', kind: 'board' }),
        ],
      }),
      '/trash',
    )
    expect(screen.getByRole('heading', { level: 1, name: 'ごみ箱' })).toBeTruthy()
    const table = await screen.findByRole('table')
    const far = within(table).getByRole('row', { name: /まだ先/ })
    expect(within(far).getByText('あと 20 日')).toBeTruthy()
    expect(within(far).queryByText('まもなく')).toBeNull()
    const near = within(table).getByRole('row', { name: /もうすぐ/ })
    expect(within(near).getByText('あと 2 日')).toBeTruthy()
    expect(within(near).getByText('まもなく')).toBeTruthy()
    expect(within(near).getByRole('img', { name: 'ホワイトボード' })).toBeTruthy()
    expect(unnamedButtons()).toEqual([])
    expect(
      within(screen.getAllByRole('navigation', { name: 'メニュー' })[0])
        .getByRole('link', { name: 'ごみ箱' })
        .getAttribute('aria-current'),
    ).toBe('page')
  })

  test('「戻す」で一覧へ戻り、ごみ箱から消える。ボタンの名前は「（題） を戻す」', async () => {
    const server = fakeServer({ trash: [trashed({ id: 'r', left: 10, title: '戻すもの' })] })
    const { router } = await renderShell(server, '/trash')
    const button = await screen.findByRole('button', { name: '戻すもの を戻す' })
    await press(() => fireEvent.click(button))
    expect(await screen.findByText('「戻すもの」を戻しました')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('button', { name: '戻すもの を戻す' })).toBeNull())
    expect(screen.getByRole('heading', { name: 'ごみ箱は空です' })).toBeTruthy()
    const call = server.calls.find((value) => value.path === '/api/artifacts/r/restore')
    expect(call?.method).toBe('POST')
    expect(call?.idempotencyKey).toBeTruthy()
    await press(() =>
      fireEvent.click(
        within(screen.getAllByRole('navigation', { name: 'メニュー' })[0]).getByRole('link', { name: '一覧' }),
      ),
    )
    expect(router.state.location.pathname).toBe('/')
    expect(await screen.findByRole('link', { name: '戻すもの' })).toBeTruthy()
  })

  test('空のときの言葉。行が無いので「完全に消す」も出ない', async () => {
    await renderShell(fakeServer(), '/trash')
    expect(await screen.findByRole('heading', { name: 'ごみ箱は空です' })).toBeTruthy()
    expect(screen.getByText('消したものは30日のあいだここに残り、30日を過ぎたものから順に消えます。')).toBeTruthy()
    expect(document.body.textContent).not.toContain('完全に')
  })

  // fix 54: 1回に消せる数に限りがあるので、「30日後に消えます」と言い切らない（仕様設計の決め、直し A の 1）。
  test('ごみ箱の言葉は「30日を過ぎたものから順に消えます」。日本語と英語の両方で、言い切らない', async () => {
    await renderShell(fakeServer({ trash: [trashed({ left: 5 })] }), '/trash')
    expect(
      await screen.findByText(
        '消したものは、30日のあいだここに残り、その間は戻せます。30日を過ぎたものから順に消えます。',
      ),
    ).toBeTruthy()
    for (const locale of ['ja', 'en'] as const) {
      setLocale(locale)
      const lead = t('trash.lead')
      const empty = t('trash.empty.body')
      if (locale === 'ja') {
        for (const text of [lead, empty]) expect(text).toContain('30日を過ぎたものから順に消えます')
        for (const text of [lead, empty]) expect(text).not.toMatch(/30日後に消え/)
      } else {
        for (const text of [lead, empty]) expect(text).toContain('removed, oldest first')
        for (const text of [lead, empty]) expect(text).not.toMatch(/deleted (after|in) 30 days/i)
      }
    }
    setLocale('ja')
  })

  // SPEC v04 10.2a の小さな直し（付録B の A10）: 持ち主向けの「完全に消す」。押す前に確かめの窓。
  test('行には「戻す」と「完全に消す」。名前は「（題） を完全に消す」', async () => {
    await renderShell(fakeServer({ trash: [trashed({ left: 5, title: '消すもの' })] }), '/trash')
    const table = await screen.findByRole('table')
    expect(
      within(table)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['戻す', '完全に消す'])
    expect(within(table).getByRole('button', { name: '消すもの を完全に消す' })).toBeTruthy()
    expect(unnamedButtons()).toEqual([])
  })

  test('「完全に消す」は確かめの窓を出す。やめる・Esc では送らず、押したボタンに焦点が戻る', async () => {
    const server = fakeServer({ trash: [trashed({ id: 'p', left: 5, title: '消すもの' })] })
    await renderShell(server, '/trash')
    const button = await screen.findByRole('button', { name: '消すもの を完全に消す' })
    for (const close of ['cancel', 'escape'] as const) {
      button.focus()
      await press(() => fireEvent.click(button))
      const dialog = await screen.findByRole('alertdialog')
      expect(within(dialog).getByRole('heading', { name: '「消すもの」を完全に消しますか？' })).toBeTruthy()
      expect(dialog.textContent).toContain('もう戻せません')
      expect(dialog.textContent).toContain('消えるまで時間がかかることがあります')
      if (close === 'cancel') await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' })))
      else await press(() => fireEvent.keyDown(dialog, { key: 'Escape' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
      // 要素どうしを toBe で比べない（外れた回の文字にする分が重い。TF-8）。
      await waitFor(() => expect(document.activeElement === button).toBe(true))
    }
    expect(server.calls.filter((call) => call.method === 'DELETE')).toEqual([])
    expect(screen.getByRole('row', { name: /消すもの/ })).toBeTruthy()
  })

  test('窓の「完全に消す」で DELETE /api/trash/:id を送り（冪等キーつき）、行が消えて、知らせが出る', async () => {
    const server = fakeServer({
      trash: [trashed({ id: 'p', left: 5, title: '消すもの' }), trashed({ id: 'q', left: 9, title: '残すもの' })],
    })
    await renderShell(server, '/trash')
    await press(() => fireEvent.click(screen.getByRole('button', { name: '消すもの を完全に消す' })))
    const dialog = await screen.findByRole('alertdialog')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '完全に消す' })))
    expect(
      await screen.findByText('「消すもの」を完全に消しています。消えるまで時間がかかることがあります。'),
    ).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('row', { name: /消すもの/ })).toBeNull())
    expect(screen.getByRole('row', { name: /残すもの/ })).toBeTruthy()
    const calls = server.calls.filter((call) => call.method === 'DELETE')
    expect(calls.map((call) => call.path)).toEqual(['/api/trash/p'])
    expect(calls[0].idempotencyKey).toBeTruthy()
    // 行が消えたので、焦点は表へ（body に落とさない）。
    await waitFor(() => expect(document.activeElement?.id).toBe('trash-table'))
  })

  test('完全に消せなかったら、理由を知らせて、行は残す', async () => {
    const server = fakeServer({ trash: [trashed({ id: 'p', left: 5, title: '消すもの' })] })
    await renderShell(server, '/trash')
    const button = await screen.findByRole('button', { name: '消すもの を完全に消す' })
    await press(() => fireEvent.click(button))
    const dialog = await screen.findByRole('alertdialog')
    server.store.fail = 503
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '完全に消す' })))
    // 知らせ（sonner）は、ほかのテストのものが残っていることがあるので、1つ以上あればよい。
    expect(
      (await screen.findAllByText('できませんでした。今はつながりません。少し待ってから、もう一度ためしてください。'))
        .length,
    ).toBeGreaterThan(0)
    server.store.fail = 0
    expect(screen.getByRole('row', { name: /消すもの/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: '消すもの を完全に消す' }).hasAttribute('disabled')).toBe(false)
  })

  test('読めないときは伝えて、読み直せる', async () => {
    const server = fakeServer({ trash: [trashed({ left: 9, title: '読めた' })] })
    server.store.fail = 503
    await renderShell(server, '/trash')
    expect(await screen.findByText('ごみ箱を読めませんでした')).toBeTruthy()
    server.store.fail = 0
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'つなぎ直す' })))
    expect(await screen.findByRole('row', { name: /読めた/ })).toBeTruthy()
  })

  test('daysLeft: 切り上げ、過ぎたら 0', () => {
    const now = Date.UTC(2026, 10, 25)
    expect(daysLeft(new Date(now + 2.1 * DAY).toISOString(), now)).toBe(3)
    expect(daysLeft(new Date(now + 1).toISOString(), now)).toBe(1)
    expect(daysLeft(new Date(now - DAY).toISOString(), now)).toBe(0)
    expect(daysLeft('broken', now)).toBe(0)
  })
})

describe('ごみ箱: 上限で戻せないとき（TK-2。TC-4 の宿題）', () => {
  test('戻すのも作るのと同じに数えると、どの上限か・数を出し、使用量へ案内する。行は残る', async () => {
    const server = fakeServer({ trash: [trashed({ id: 'r', left: 10, title: '戻したい' })] })
    const real = server.fetcher
    server.fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/restore'))
        return Response.json(
          { error: 'limit_reached', message: 'x', fix: 'y', limit: 'artifacts', max: 30, used: 30 },
          { status: 403 },
        )
      return real(input, init)
    }) as typeof fetch
    const { router } = await renderShell(server, '/trash')
    await press(() => fireEvent.click(screen.getByRole('button', { name: '戻したい を戻す' })))
    const toast = await screen.findByText(/戻せませんでした。ごみ箱から戻すのも、新しく作るのと同じに数えます。/)
    expect(toast.textContent).toContain('30')
    expect(toast.textContent).toContain('設定の「使用量」')
    expect(screen.getByRole('row', { name: /戻したい/ })).toBeTruthy()
    await press(() => fireEvent.click(screen.getByRole('button', { name: '使用量を見る' })))
    expect(router.state.location.pathname).toBe('/settings')
    expect(router.state.location.hash).toBe('#usage')
  })
})
