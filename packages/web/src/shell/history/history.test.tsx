import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, info, press, renderFrame, unnamedButtons, version, withRole } from '@/shell/topbar/testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  // 版の時刻の既定は「今の数分前」なので、0時の直後に回すと「今日」の見出しが無くなる。時計を昼に止める。
  setSystemTime(new Date('2026-11-25T03:00:00.000Z'))
})

afterEach(() => {
  setSystemTime()
})

async function openHistory() {
  await screen.findByText('doc body')
  await press(() => fireEvent.keyDown(screen.getByRole('button', { name: 'そのほかの操作' }), { key: 'Enter' }))
  const menu = await screen.findByRole('menu')
  await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '版の履歴' })))
  const panel = await screen.findByRole('complementary', { name: '版の履歴' })
  await waitFor(() => expect(within(panel).queryByText('版の履歴を読み込み中…')).toBeNull())
  return panel
}

const SAMPLE = () => [
  version(1, { trigger: 'auto', createdAt: '2026-11-20T00:30:00.000Z' }),
  version(2, { trigger: 'manual', createdBy: { kind: 'person', userId: 'u-x', name: null } }),
  version(3, { trigger: 'agent_done', createdBy: { kind: 'agent', userId: 'u-me', name: '下書き係' } }),
  version(4, { trigger: 'auto', createdBy: { kind: 'system', userId: null, name: null } }),
]

/** 確かめの窓で「この版に戻す」を押す。 */
async function confirmRestore() {
  const dialog = await screen.findByRole('alertdialog')
  await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'この版に戻す' })))
}

describe('版の履歴: エージェントの版（T2a-11）', () => {
  test('頼んだ人の名前と「エージェント」の札。エージェントの名前は、札の吹き出しと読み上げに出る', async () => {
    await renderFrame(
      frameServer({
        versions: [
          version(1, { trigger: 'auto' }),
          version(2, {
            trigger: 'manual',
            createdBy: { kind: 'agent', userId: 'u-asker', name: 'さき', agentName: 'Claude Desktop' },
          }),
        ],
        current: 2,
      }),
    )
    const panel = await openHistory()
    const row = within(panel).getAllByRole('listitem')[0] as HTMLElement
    expect(within(row).getByText('さき が頼んだエージェント「Claude Desktop」')).toBeTruthy()
    expect(within(row).getByText('エージェント').getAttribute('title')).toBe('Claude Desktop')
    expect(within(row).getByText('さき').getAttribute('aria-hidden')).toBe('true')
  })
})

describe('版の履歴（芯: 一覧と復元）', () => {
  test('一覧: いつ・だれが・どう保存したか。今の版には「今の版」の札。名前の無い人は「利用者」、エージェントは札つき', async () => {
    await renderFrame(frameServer({ versions: SAMPLE(), current: 4 }))
    const panel = await openHistory()
    await waitFor(() =>
      expect(document.activeElement === within(panel).getByRole('heading', { name: '版の履歴' })).toBe(true),
    )
    const rows = within(panel).getAllByRole('listitem')
    expect(rows.map((row) => within(row).getByText(/^版 \d$/).textContent)).toEqual(['版 4', '版 3', '版 2', '版 1'])
    expect(within(rows[0]).getByText('今の版')).toBeTruthy()
    expect(within(rows[0]).getByText('自動')).toBeTruthy()
    expect(within(rows[1]).getByText('下書き係')).toBeTruthy()
    expect(within(rows[1]).getByText('エージェント')).toBeTruthy()
    expect(within(rows[1]).getByText('作業の終わりに保存')).toBeTruthy()
    // 読み上げは1文（T2a-11）。エージェントの名前が無い版は「○○ が頼んだエージェント」。
    expect(within(rows[1]).getByText('下書き係 が頼んだエージェント')).toBeTruthy()
    expect(within(rows[2]).getByText('利用者')).toBeTruthy()
    expect(within(rows[2]).getByText('手で保存')).toBeTruthy()
    // 日ごとの見出し（今日と、前の日）。
    expect(within(panel).getByRole('heading', { level: 3, name: '今日' })).toBeTruthy()
    expect(within(panel).getAllByRole('heading', { level: 3 }).length).toBe(2)
    // 今の版には「戻す」が無く、ほかの版にはある。名前の無いボタンが無い。
    expect(within(rows[0]).queryByRole('button', { name: /に戻す/ })).toBeNull()
    expect(within(rows[1]).getByRole('button', { name: /^版 3（.+）に戻す$/ })).toBeTruthy()
    expect(unnamedButtons(panel)).toEqual([])
    // Esc で閉じると、焦点はメニューのボタン（そのほかの操作）へ戻る。
    await press(() => fireEvent.keyDown(panel, { key: 'Escape' }))
    expect(screen.queryByRole('complementary', { name: '版の履歴' })).toBeNull()
    await waitFor(() =>
      expect(document.activeElement === screen.getByRole('button', { name: 'そのほかの操作' })).toBe(true),
    )
  })

  test('「この版に戻す」は確かめの窓を出してから戻し、新しい版として足す。「元に戻す」で戻す前の版に戻せる', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    const panel = await openHistory()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 2（.+）に戻す$/ })))
    await confirmRestore()
    await waitFor(() =>
      expect(server.calls.some((call) => call.path === '/api/artifacts/d1/versions/2/restore')).toBe(true),
    )
    const post = server.calls.find((call) => call.path === '/api/artifacts/d1/versions/2/restore')
    expect(post?.method).toBe('POST')
    expect(post?.idempotencyKey).toBeTruthy()
    const done = await screen.findByText('版 2 に戻しました')
    // 前の版は残り、戻した版が新しく足される（今の版が 5）。
    const rows = await within(panel).findAllByRole('listitem')
    await waitFor(() => expect(within(rows[0]).queryByText('版 5')).toBeTruthy())
    expect(within(panel).getByText('版 2 に戻した')).toBeTruthy()
    expect(within(panel).getAllByRole('listitem')).toHaveLength(5)
    const toastItem = done.closest('li') as HTMLElement
    await press(() => fireEvent.click(within(toastItem).getByRole('button', { name: '元に戻す' })))
    await waitFor(() =>
      expect(server.calls.some((call) => call.path === '/api/artifacts/d1/versions/4/restore')).toBe(true),
    )
  })

  test('確かめの窓で「やめる」を選ぶと、何も送らない。窓には前の版が消えないことを書く', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    const panel = await openHistory()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 2（.+）に戻す$/ })))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('版 2 に戻しますか')).toBeTruthy()
    expect(dialog.textContent).toContain('前の版はどれも消えません')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' })))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(server.calls.some((call) => call.path.endsWith('/restore'))).toBe(false)
  })

  test('版を保存（編集の人）', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    const panel = await openHistory()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: '版を保存' })))
    expect(await screen.findByText('版 5 を保存しました')).toBeTruthy()
  })

  test('閲覧・コメントの人は見るだけ（戻す・保存を出さない）', async () => {
    for (const role of ['viewer', 'commenter'] as const) {
      const { view } = await renderFrame(frameServer({ artifact: withRole(role), versions: SAMPLE(), current: 4 }))
      const panel = await openHistory()
      expect(within(panel).queryByRole('button', { name: /に戻す/ })).toBeNull()
      expect(within(panel).queryByRole('button', { name: '版を保存' })).toBeNull()
      view.unmount()
    }
  })

  test('公開リンクで共有中に断られた（承認が要る）ときは、理由を出す', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    const panel = await openHistory()
    server.store.refuseNext = { status: 403, error: 'approval_required' }
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 1（.+）に戻す$/ })))
    await confirmRestore()
    expect(await screen.findByText(/人の承認が要ります。 文書は変わっていません。/)).toBeTruthy()
  })

  test('戻すと大きさの上限を越える（413 version_too_large）ときは、「大きすぎて戻せません」と、文書は変わらないことを出す', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    const panel = await openHistory()
    server.store.refuseNext = { status: 413, error: 'version_too_large' }
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 1（.+）に戻す$/ })))
    await confirmRestore()
    expect(
      await screen.findByText(
        '戻せませんでした。大きすぎて戻せません。この版に戻すと、文書の大きさの上限を越えます。 文書は変わっていません。',
      ),
    ).toBeTruthy()
    // 版は増えず、今の版も変わらない。成功の知らせ（「元に戻す」）も出ない。
    expect(server.store.versions).toHaveLength(4)
    expect(server.store.current).toBe(4)
    expect(within(panel).getAllByRole('listitem')).toHaveLength(4)
    expect(within(within(panel).getAllByRole('listitem')[0]).getByText('今の版')).toBeTruthy()
    expect(screen.queryByText(/に戻しました/)).toBeNull()
  })

  test('版が1つ・無いときは説明だけ。絞り込みで当てはまらないときもそう伝える', async () => {
    let { view } = await renderFrame(frameServer({ versions: [version(1)], current: 1 }))
    let panel = await openHistory()
    expect(within(panel).getByText('まだ版は1つです。節目ごとに、自動で残ります。')).toBeTruthy()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: 'エージェント' })))
    expect(within(panel).getByText('当てはまる版はありません。')).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'エージェント' }).getAttribute('aria-pressed')).toBe('true')
    view.unmount()
    ;({ view } = await renderFrame(frameServer({ artifact: info(), versions: [], current: 0 })))
    panel = await openHistory()
    expect(within(panel).getByText('まだ版はありません。節目ごとに、自動で残ります。')).toBeTruthy()
  })

  test('絞り込み「エージェント」は、エージェントの版だけを出す', async () => {
    await renderFrame(frameServer({ versions: SAMPLE(), current: 4 }))
    const panel = await openHistory()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: 'エージェント' })))
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1)
    expect(within(panel).getByText('下書き係')).toBeTruthy()
  })

  test('読めないときは「もう一度」', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    await screen.findByText('doc body')
    server.store.fail = 503
    await press(() => fireEvent.keyDown(screen.getByRole('button', { name: 'そのほかの操作' }), { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '版の履歴' })))
    const panel = await screen.findByRole('complementary', { name: '版の履歴' })
    expect(await within(panel).findByText('版を読めませんでした')).toBeTruthy()
    server.store.fail = 0
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: 'もう一度' })))
    expect(await within(panel).findByText('版 4')).toBeTruthy()
  })
})

describe('一覧の行から戻した後の「元に戻す」も、戻す直前の中身へ（T2b-3a）', () => {
  test('一覧を読んだ後に、ほかの人が版を足し、版になっていない直しもある → 戻す前に写した版へ', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 4 })
    await renderFrame(server)
    const panel = await openHistory()
    // 一覧を読んだ後で、B が直す（版 5 が保存され、さらに版になっていない直し）。一覧はまだ版 4 が今の版のまま。
    server.store.versions = [...server.store.versions, version(5)]
    server.store.current = 5
    server.store.unsaved = true
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 2（.+）に戻す$/ })))
    await confirmRestore()
    const toastItem = (await screen.findByText('版 2 に戻しました')).closest('li') as HTMLElement
    await press(() => fireEvent.click(within(toastItem).getByRole('button', { name: '元に戻す' })))
    // 部屋は版 6 に B の直しを写し、版 7 に戻した。「元に戻す」は版 6 へ（一覧で見えていた版 4 ではない）。
    await waitFor(() =>
      expect(server.calls.some((call) => call.path === '/api/artifacts/d1/versions/6/restore')).toBe(true),
    )
    expect(server.calls.some((call) => call.path === '/api/artifacts/d1/versions/4/restore')).toBe(false)
  })
})
