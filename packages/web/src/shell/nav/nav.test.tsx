import { beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { login } from '@/lib/login'
import { artifact, fakeServer, press, renderShell, unnamedButtons } from '@/shell/list/testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]

describe('左のメニュー', () => {
  test('一覧、エージェントとつなぐ、フォルダ、ごみ箱、設定、自分 が並び、今いる所は aria-current', async () => {
    await renderShell(fakeServer({ folders: [{ id: 'f1', orgId: 'org', name: '見本の案件', parentId: null }] }))
    const menu = nav()
    const home = within(menu).getByRole('link', { name: '一覧' })
    expect(home.getAttribute('aria-current')).toBe('page')
    expect(within(menu).getByRole('button', { name: 'エージェントとつなぐ' })).toBeTruthy()
    expect(await within(menu).findByRole('link', { name: '見本の案件' })).toBeTruthy()
    expect(within(menu).getByRole('link', { name: 'ごみ箱' }).getAttribute('href')).toBe('/trash')
    expect(within(menu).getByRole('link', { name: '設定' }).getAttribute('href')).toBe('/settings')
    expect(within(menu).getByRole('button', { name: '自分のメニュー' })).toBeTruthy()
    expect(unnamedButtons(menu)).toEqual([])
  })

  test('フォルダを押すと、そのフォルダの中身だけを出し、題がフォルダの名前になる（C2）', async () => {
    const server = fakeServer({
      items: [artifact({ title: '中の文書', folderId: 'f1' }), artifact({ title: '外の文書' })],
      folders: [{ id: 'f1', orgId: 'org', name: '社内', parentId: null }],
    })
    const { router } = await renderShell(server)
    await screen.findByRole('link', { name: '外の文書' })
    await press(() => fireEvent.click(within(nav()).getByRole('link', { name: '社内' })))
    expect(router.state.location.search).toBe('?folder=f1')
    expect(await screen.findByRole('heading', { level: 1, name: '社内' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('link', { name: '外の文書' })).toBeNull())
    expect(screen.getByRole('link', { name: '中の文書' })).toBeTruthy()
    expect(within(nav()).getByRole('link', { name: '社内' }).getAttribute('aria-current')).toBe('page')
    expect(within(nav()).getByRole('link', { name: '一覧' }).getAttribute('aria-current')).toBeNull()
  })

  test('フォルダを作る: 名前を入れて作ると、メニューに出て、そのフォルダが開く', async () => {
    const server = fakeServer()
    const { router } = await renderShell(server)
    await screen.findByText('フォルダはまだありません')
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: 'フォルダを作る' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダを作る' })
    const input = within(dialog).getByRole('textbox', { name: 'フォルダの名前' })
    await press(() => fireEvent.change(input, { target: { value: '下書き置き場' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    expect(await within(nav()).findByRole('link', { name: '下書き置き場' })).toBeTruthy()
    expect(router.state.location.search).toBe('?folder=f1')
    const post = server.calls.find((call) => call.method === 'POST' && call.path === '/api/folders')
    expect(post?.body).toEqual({ name: '下書き置き場' })
    expect(post?.idempotencyKey).toBeTruthy()
  })

  test('「エージェントとつなぐ」と「エージェントから作る」のタイルは、同じ手引きの窓を開く', async () => {
    await renderShell(fakeServer())
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: 'エージェントとつなぐ' })))
    let dialog = await screen.findByRole('dialog', { name: 'エージェントから作る' })
    expect(within(dialog).getByText(`${location.origin}/mcp`)).toBeTruthy()
    await press(() => fireEvent.keyDown(dialog, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await press(() => fireEvent.click(screen.getByRole('button', { name: /^エージェントから作る/ })))
    dialog = await screen.findByRole('dialog', { name: 'エージェントから作る' })
    expect(within(dialog).getByRole('link', { name: '設定を開く' })).toBeTruthy()
  })

  test('「メニューを閉じる」でメニューを畳み、「メニューを開く」で戻す', async () => {
    await renderShell(fakeServer())
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: 'メニューを閉じる' })))
    expect(screen.queryByRole('navigation', { name: 'メニュー' })).toBeNull()
    const open = screen.getByRole('button', { name: 'メニューを開く' })
    expect(open.getAttribute('title')).toBe('メニューを開く')
    await press(() => fireEvent.click(open))
    expect(screen.getAllByRole('navigation', { name: 'メニュー' }).length).toBeGreaterThan(0)
  })

  test('メニューの中身を読めないときは、そう伝えて読み直せる', async () => {
    const server = fakeServer({ folders: [{ id: 'f1', orgId: 'org', name: 'あとで出る', parentId: null }] })
    server.store.fail = 503
    await renderShell(server)
    expect(await within(nav()).findByText(/メニューの中身を読めませんでした。/)).toBeTruthy()
    server.store.fail = 0
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: 'もう一度読む' })))
    expect(await within(nav()).findByRole('link', { name: 'あとで出る' })).toBeTruthy()
  })

  test('「自分」のメニューに名前つきの「ログアウト」があり、キーボードだけで選ぶとログアウトの導線へ進む', async () => {
    const signOut = spyOn(login, 'signOut').mockResolvedValue(undefined)
    try {
      await renderShell(fakeServer())
      const trigger = within(nav()).getByRole('button', { name: '自分のメニュー' })
      await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
      const menu = await screen.findByRole('menu')
      const item = within(menu).getByRole('menuitem', { name: 'ログアウト' })
      expect(signOut).toHaveBeenCalledTimes(0)
      await press(() => fireEvent.keyDown(item, { key: 'Enter' }))
      expect(signOut).toHaveBeenCalledTimes(1)
    } finally {
      signOut.mockRestore()
    }
  })

  test('ログアウトに失敗したら、そう伝える（画面は移らない）', async () => {
    const signOut = spyOn(login, 'signOut').mockRejectedValue(new Error('offline'))
    try {
      await renderShell(fakeServer())
      await press(() =>
        fireEvent.keyDown(within(nav()).getByRole('button', { name: '自分のメニュー' }), { key: 'Enter' }),
      )
      const menu = await screen.findByRole('menu')
      await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'ログアウト' })))
      expect(await screen.findByText('ログアウトできませんでした。もう一度お試しください。')).toBeTruthy()
    } finally {
      signOut.mockRestore()
    }
  })

  test('中身へ飛ぶ隠しリンクが、いちばん先にある', async () => {
    await renderShell(fakeServer())
    const links = screen.getAllByRole('link')
    expect(links[0].textContent).toBe('中身へ飛ぶ')
    expect(links[0].getAttribute('href')).toBe('#main')
    expect(document.getElementById('main')).toBeTruthy()
  })
})
