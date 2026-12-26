import { beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { type OrgAllowance, orgKindRules } from '@app/shared'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { login } from '@/lib/login'
import { artifact, fakeServer, press, renderShell, unnamedButtons } from '@/shell/list/testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]

const MIB = 1024 * 1024
const ORGS = {
  orgs: [{ id: 'org', name: '自分', kind: 'personal' as const, role: 'owner' as const }],
  currentOrgId: 'org',
}

function allowance(fields: Partial<OrgAllowance> = {}, bytes = { used: 12 * MIB, max: (100 * MIB) as number | null }) {
  return {
    orgId: 'org',
    source: 'plan',
    plan: 'free',
    items: {
      artifacts: { used: 1, max: 30, remaining: 29 },
      attachmentBytes: { ...bytes, remaining: bytes.max === null ? null : bytes.max - bytes.used },
      publicLinks: { used: 0, max: 3, remaining: 3 },
      members: { used: 1, max: 1, remaining: 0 },
    },
    fileMaxBytes: 25 * MIB,
    kinds: { ...orgKindRules({ create: true, publicLink: true }), page: { create: true, publicLink: false } },
    problems: [],
    ...fields,
  } as OrgAllowance
}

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

  test('最近使ったもの: 開いたものだけを、新しく開いた順に、スターと同じ形で出す', async () => {
    const server = fakeServer({
      items: [
        artifact({ id: 'old', title: '先週の議事録', openedAt: '2026-12-01T00:00:00.000Z' }),
        artifact({ id: 'never', title: '開いていない文書' }),
        artifact({ id: 'new', kind: 'board', title: '新しいボード', openedAt: '2026-12-10T00:00:00.000Z' }),
      ],
    })
    await renderShell(server)
    const menu = nav()
    const heading = await within(menu).findByRole('heading', { level: 2, name: '最近使ったもの' })
    const list = heading.nextElementSibling as HTMLElement
    const links = within(list).getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['新しいボード', '先週の議事録'])
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/b/new', '/d/old'])
    expect(within(menu).queryByRole('link', { name: '開いていない文書' })).toBeNull()
    const asked = server.calls.find((call) => call.path.startsWith('/api/artifacts?filter=recent'))
    expect(asked?.path).toContain('limit=5')
    expect(unnamedButtons(menu)).toEqual([])
  })

  test('最近使ったものが無いときは、見出しごと出さない', async () => {
    await renderShell(fakeServer({ items: [artifact({ title: 'まだ開いていない' })] }))
    await screen.findByRole('link', { name: 'まだ開いていない' })
    expect(within(nav()).queryByRole('heading', { name: '最近使ったもの' })).toBeNull()
  })

  test('保存容量: 量を文字で出し、目盛りに名前と値があり、押すと設定の使用量へ。ごみ箱も残る', async () => {
    const server = fakeServer({ orgs: ORGS })
    server.store.limits = allowance()
    await renderShell(server)
    const menu = nav()
    const link = await within(menu).findByRole('link', { name: /^保存容量/ })
    expect(link.textContent).toContain('12 MiB / 100 MiB')
    expect(link.getAttribute('href')).toBe('/settings#usage')
    // 量は目盛りが読み上げる。リンクの名前には入れない（2度読まない）。
    expect(within(menu).getByRole('link', { name: '保存容量' })).toBe(link)
    const meter = within(menu).getByRole('meter', { name: '保存容量' })
    expect(meter.getAttribute('aria-valuenow')).toBe(String(12 * MIB))
    expect(meter.getAttribute('aria-valuemin')).toBe('0')
    expect(meter.getAttribute('aria-valuemax')).toBe(String(100 * MIB))
    expect(meter.getAttribute('aria-valuetext')).toBe('12 MiB / 100 MiB')
    expect(server.calls.some((call) => call.path === '/api/org/limits?orgId=org')).toBe(true)
    expect(within(menu).getByRole('link', { name: 'ごみ箱' }).getAttribute('href')).toBe('/trash')
  })

  test('保存容量: 上限の無い項目は使った量だけ（目盛りは出さない）', async () => {
    const server = fakeServer({ orgs: ORGS })
    server.store.limits = allowance({}, { used: 3 * MIB, max: null })
    await renderShell(server)
    const link = await within(nav()).findByRole('link', { name: /^保存容量/ })
    expect(link.textContent).toContain('3 MiB 使用中')
    // 目盛りが無いときは、量をリンクの名前で読む。
    expect(within(nav()).getByRole('link', { name: /^保存容量.*3 MiB 使用中/ })).toBe(link)
    expect(within(nav()).queryByRole('meter')).toBeNull()
  })

  test('保存容量: 上限の無いサーバー（source: none）・口の無いサーバーでは、黙って出さない', async () => {
    const none = fakeServer({ orgs: ORGS })
    none.store.limits = allowance({ source: 'none', plan: null })
    const first = await renderShell(none)
    await waitFor(() => expect(none.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {}) // 答えを描き終えるまで待つ
    expect(within(nav()).queryByRole('link', { name: /^保存容量/ })).toBeNull()
    expect(within(nav()).queryByRole('meter')).toBeNull()
    first.view.unmount()

    const missing = fakeServer({ orgs: ORGS })
    await renderShell(missing)
    await waitFor(() => expect(missing.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    expect(within(nav()).queryByRole('link', { name: /^保存容量/ })).toBeNull()
    expect(within(nav()).queryByRole('alert')).toBeNull()
  })

  test('中身へ飛ぶ隠しリンクが、いちばん先にある', async () => {
    await renderShell(fakeServer())
    const links = screen.getAllByRole('link')
    expect(links[0].textContent).toBe('中身へ飛ぶ')
    expect(links[0].getAttribute('href')).toBe('#main')
    expect(document.getElementById('main')).toBeTruthy()
  })
})

describe('名前が替わった知らせ（SPEC_projects T1）', () => {
  const starredServer = () => fakeServer({ items: [artifact({ title: '星の文書', starred: true })] })

  test('1回出て、閉じると焦点はスターの見出しへ移り、このブラウザーに覚えて二度と出ない', async () => {
    const first = await renderShell(starredServer())
    const notice = await within(nav()).findByTestId('star-rename-notice')
    expect(notice.textContent).toContain('ピン留めは「スター」に名前が変わりました。')
    await press(() => fireEvent.click(within(notice).getByRole('button', { name: '知らせを閉じる' })))
    expect(within(nav()).queryByTestId('star-rename-notice')).toBeNull()
    expect(document.activeElement).toBe(within(nav()).getByTestId('nav-starred-heading'))
    expect(localStorage.length).toBeGreaterThan(0)
    first.view.unmount()

    await renderShell(starredServer())
    expect(await within(nav()).findByText('星の文書')).toBeTruthy()
    expect(within(nav()).queryByTestId('star-rename-notice')).toBeNull()
  })

  test('localStorage が使えなくても閉じられ、焦点は見出しへ移る', async () => {
    const setItem = spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    try {
      await renderShell(starredServer())
      const notice = await within(nav()).findByTestId('star-rename-notice')
      await press(() => fireEvent.click(within(notice).getByRole('button', { name: '知らせを閉じる' })))
      expect(within(nav()).queryByTestId('star-rename-notice')).toBeNull()
      expect(document.activeElement).toBe(within(nav()).getByTestId('nav-starred-heading'))
    } finally {
      setItem.mockRestore()
    }
  })
})
