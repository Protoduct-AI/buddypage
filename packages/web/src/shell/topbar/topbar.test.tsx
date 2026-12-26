import { beforeEach, describe, expect, test } from 'bun:test'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { noteOpened, OPENED_RESEND_MS, resetNoteOpened } from './api'
import {
  childFrame,
  fakeClipboard,
  frameServer,
  info,
  PEOPLE,
  press,
  renderFrame,
  unnamedButtons,
  version,
  withRole,
} from './testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

async function openTitleMenu(title = '在庫しらべの報告') {
  const trigger = await screen.findByRole('button', { name: `${title}（題のメニュー）` })
  await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
  return screen.findByRole('menu')
}

async function openMore() {
  await press(() => fireEvent.keyDown(screen.getByRole('button', { name: 'そのほかの操作' }), { key: 'Enter' }))
  return screen.findByRole('menu')
}

describe('上の帯（C3: 題のメニュー、人のアイコン、コメント、共有、閉じる）', () => {
  test('オーナーには、一覧に戻る・題のメニュー・コメント・編集中・共有・そのほか が出て、中の画面も出る', async () => {
    await renderFrame(frameServer())
    expect(await screen.findByText('doc body')).toBeTruthy()
    const back = screen.getByRole('link', { name: '一覧に戻る' })
    expect(back.getAttribute('href')).toBe('/')
    expect(screen.getByRole('button', { name: '在庫しらべの報告（題のメニュー）' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'コメントの欄を出す' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '編集中。編集と閲覧を切り替える' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '共有' })).toBeTruthy()
    expect(screen.getByRole('img', { name: '文書' })).toBeTruthy()
    expect(document.title).toBe('在庫しらべの報告')
  })

  test('絵だけのボタンにも全部名前があり、乗せたときの名前が読み上げの名前と同じ', async () => {
    await renderFrame(frameServer())
    await screen.findByText('doc body')
    await act(async () => childFrame.current?.reportPeople(PEOPLE))
    expect(unnamedButtons()).toEqual([])
    for (const name of [
      '一覧に戻る',
      'そのほかの操作',
      'コメントの欄を出す',
      '共有',
      '編集中。編集と閲覧を切り替える',
    ]) {
      const node = screen.getByRole(name === '一覧に戻る' ? 'link' : 'button', { name })
      expect(node.getAttribute('title')).toBe(name)
    }
  })

  test('空の題は「無題の文書」、ボードは「無題のボード」と出す', async () => {
    const server = frameServer({ artifact: info({ id: 'b1', kind: 'board', title: '' }) })
    await renderFrame(server, '/b/b1')
    expect(await screen.findByRole('button', { name: '無題のボード（題のメニュー）' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'ホワイトボード' })).toBeTruthy()
    // 上の帯の種類の絵は、一覧と同じ種類の色（2026-12-06）。
    expect(screen.getByRole('img', { name: 'ホワイトボード' }).className).toContain('text-(--color-kind-board)')
  })

  test('開いている人は、名前とエージェントの区別を文字でも伝える（色だけにしない）', async () => {
    await renderFrame(frameServer())
    await screen.findByText('doc body')
    await act(async () => childFrame.current?.reportPeople(PEOPLE))
    expect(screen.getByRole('img', { name: '開いている人: はるか、みお、下書き係（エージェント）' })).toBeTruthy()
  })

  test('部屋の様子（保存済み・再接続中・保存できない・つながらない）を、絵と文字で出す', async () => {
    await renderFrame(frameServer())
    await screen.findByText('doc body')
    await act(async () => childFrame.current?.reportStatus('saved'))
    expect(screen.getByRole('status').textContent).toContain('保存済み')
    await act(async () => childFrame.current?.reportStatus('reconnecting'))
    expect(screen.getByRole('status').textContent).toContain('再接続中')
    await act(async () => childFrame.current?.reportStatus('save-failed'))
    expect(screen.getByRole('status').textContent).toContain('今は保存できません。少し待ってください')
    let retried = 0
    await act(async () => childFrame.current?.reportStatus('offline', () => retried++))
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('書いた分は、この画面に残っています')
    await press(() => fireEvent.click(within(alert).getByRole('button', { name: 'つなぎ直す' })))
    expect(retried).toBe(1)
  })

  test('部屋から届いた題の変更を、帯に出す', async () => {
    await renderFrame(frameServer())
    await screen.findByText('doc body')
    await act(async () => childFrame.current?.applyTitle('11月の在庫', 9))
    expect(screen.getByRole('button', { name: '11月の在庫（題のメニュー）' })).toBeTruthy()
    expect(childFrame.current?.artifact?.metaRev).toBe(9)
  })
})

describe('題を直す（オーナーだけ）', () => {
  test('題のメニューの「名前を変える」→ 打って Enter で、meta_rev つきで直す', async () => {
    const server = frameServer()
    await renderFrame(server)
    const menu = await openTitleMenu()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '名前を変える' })))
    const input = await screen.findByRole('textbox', { name: '題' })
    await waitFor(() => expect(document.activeElement === input).toBe(true))
    await press(() => fireEvent.change(input, { target: { value: '  11月の在庫  ' } }))
    await press(() => fireEvent.keyDown(input, { key: 'Enter' }))
    expect(await screen.findByRole('button', { name: '11月の在庫（題のメニュー）' })).toBeTruthy()
    const patch = server.calls.find((call) => call.method === 'PATCH')
    expect(patch?.body).toEqual({ metaRev: 3, title: '11月の在庫' })
    expect(patch?.idempotencyKey).toBeTruthy()
  })

  test('Esc でやめると、何も送らない', async () => {
    const server = frameServer()
    await renderFrame(server)
    const menu = await openTitleMenu()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '名前を変える' })))
    const input = await screen.findByRole('textbox', { name: '題' })
    await press(() => fireEvent.change(input, { target: { value: '別の題' } }))
    await press(() => fireEvent.keyDown(input, { key: 'Escape' }))
    expect(await screen.findByRole('button', { name: '在庫しらべの報告（題のメニュー）' })).toBeTruthy()
    expect(server.calls.some((call) => call.method === 'PATCH')).toBe(false)
  })

  test('ほかの所で変わっていた（409）ときは、理由を出して読み直す', async () => {
    const server = frameServer()
    await renderFrame(server)
    server.store.artifact.metaRev = 7 // 画面が知らない間に進んだ
    const menu = await openTitleMenu()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '名前を変える' })))
    const input = await screen.findByRole('textbox', { name: '題' })
    await press(() => fireEvent.change(input, { target: { value: '別の題' } }))
    await press(() => fireEvent.keyDown(input, { key: 'Enter' }))
    expect(await screen.findByText(/題を変えられませんでした/)).toBeTruthy()
    await waitFor(() => expect(childFrame.current?.artifact?.metaRev).toBe(7))
  })

  test('オーナーでない人の題のメニューには「名前を変える」と「ごみ箱へ」が無い', async () => {
    await renderFrame(frameServer({ artifact: withRole('editor') }))
    const menu = await openTitleMenu()
    const names = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent)
    expect(names).toEqual(['版の履歴', '複製する', 'スターを付ける'])
  })

  // SPEC_projects T1、4.4・4.5: 題の横の星のボタン。名前は「スター」のまま、入り切りは aria-pressed で伝える。
  test('星のボタン: 押すと /star に PUT、もう一度で DELETE。aria-pressed と星の塗りが替わる', async () => {
    const server = frameServer()
    await renderFrame(server)
    const button = await screen.findByRole('button', { name: 'スター' })
    expect(button.getAttribute('title')).toBe('スター')
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.querySelector('svg')?.getAttribute('fill')).toBe('none')
    await press(() => fireEvent.click(button))
    expect(await screen.findByText('スターを付けました')).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'スター' }).getAttribute('aria-pressed')).toBe('true'),
    )
    expect(screen.getByRole('button', { name: 'スター' }).querySelector('svg')?.getAttribute('fill')).toBe(
      'currentColor',
    )
    const menu = await openTitleMenu()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'スターを外す' })))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'スター' }).getAttribute('aria-pressed')).toBe('false'),
    )
    const starCalls = server.calls.filter((call) => call.path.endsWith('/star'))
    expect(starCalls.map((call) => call.method)).toEqual(['PUT', 'DELETE'])
  })

  test('星のボタンを答えが来る前に2回押しても、頼みは1回だけ（2回目で外れたり、同じ向きを送り直したりしない）', async () => {
    const server = frameServer()
    await renderFrame(server)
    const button = await screen.findByRole('button', { name: 'スター' })
    button.focus()
    await press(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'スター' }).getAttribute('aria-pressed')).toBe('true'),
    )
    // 送っている間も disabled にしない（焦点がボタンに残る）。
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'スター' }))
    expect(screen.getByRole('button', { name: 'スター' }).hasAttribute('disabled')).toBe(false)
    expect(server.calls.filter((call) => call.path.endsWith('/star')).map((call) => call.method)).toEqual(['PUT'])
  })
})

describe('役割ごとの見え方（C6）', () => {
  test('閲覧の人: 共有もコメントも出さず、「閲覧のみ」と「読むだけ」を文字で出す', async () => {
    await renderFrame(frameServer({ artifact: withRole('viewer') }))
    await screen.findByText('doc body')
    expect(screen.queryByRole('button', { name: '共有' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'コメントの欄を出す' })).toBeNull()
    expect(screen.getByText('閲覧のみ')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('読むだけ')
    expect(screen.getByTestId('can-edit').textContent).toBe('read only')
  })

  test('コメントの人: コメントは出し、共有は出さない。「コメントできます」', async () => {
    await renderFrame(frameServer({ artifact: withRole('commenter') }))
    await screen.findByText('doc body')
    expect(screen.getByRole('button', { name: 'コメントの欄を出す' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '共有' })).toBeNull()
    expect(screen.getByText('コメントできます')).toBeTruthy()
  })

  test('編集の人: 共有は出さない（共有を変えられるのはオーナーだけ）。編集と閲覧を切り替えられる', async () => {
    await renderFrame(frameServer({ artifact: withRole('editor') }))
    await screen.findByText('doc body')
    expect(screen.queryByRole('button', { name: '共有' })).toBeNull()
    expect(screen.getByTestId('can-edit').textContent).toBe('can edit')
    await press(() =>
      fireEvent.keyDown(screen.getByRole('button', { name: '編集中。編集と閲覧を切り替える' }), { key: 'Enter' }),
    )
    const menu = await screen.findByRole('menu')
    await press(() =>
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: '閲覧する（打ちまちがいを防ぐ）' })),
    )
    expect(screen.getByTestId('can-edit').textContent).toBe('read only')
    expect(screen.getByRole('button', { name: '閲覧中。編集と閲覧を切り替える' })).toBeTruthy()
  })

  test('見られない（404・403）ときは、題を出さず「この文書は見られません」', async () => {
    const server = frameServer()
    server.store.artifact = info({ id: 'other' })
    await renderFrame(server, '/d/d1')
    expect(await screen.findByRole('heading', { level: 1, name: 'この文書は見られません' })).toBeTruthy()
    expect(screen.queryByText('doc body')).toBeNull()
    expect(screen.queryByRole('button', { name: /題のメニュー/ })).toBeNull()
  })

  test('読めない（503）ときは「もう一度」で読み直せる', async () => {
    const server = frameServer({ fail: 503 })
    await renderFrame(server)
    expect(await screen.findByRole('heading', { level: 1, name: '読めませんでした' })).toBeTruthy()
    server.store.fail = 0
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'もう一度' })))
    expect(await screen.findByText('doc body')).toBeTruthy()
  })
})

describe('右の横の欄（コメントと版の履歴は、どちらか1つ）', () => {
  test('「…」から版の履歴を開き、コメントを開くと入れ替わる。Esc で閉じて焦点が戻る', async () => {
    const server = frameServer({ versions: [version(1), version(2)], current: 2 })
    await renderFrame(server)
    await screen.findByText('doc body')
    const menu = await openMore()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '版の履歴' })))
    const history = await screen.findByRole('complementary', { name: '版の履歴' })
    expect(history).toBeTruthy()
    const toggle = screen.getByRole('button', { name: 'コメントの欄を出す' })
    await press(() => fireEvent.click(toggle))
    expect(screen.queryByRole('complementary', { name: '版の履歴' })).toBeNull()
    const comments = await screen.findByRole('complementary', { name: 'コメント' })
    expect(screen.getByRole('button', { name: 'コメントの欄を隠す' }).getAttribute('aria-pressed')).toBe('true')
    await press(() => fireEvent.keyDown(comments, { key: 'Escape' }))
    expect(screen.queryByRole('complementary', { name: 'コメント' })).toBeNull()
  })

  // 直し H（止め置きの台帳の (イ)。Glance の ViewerTopBar.test.tsx の、開いたコメントの欄をボタンで閉じる確かめ）。
  test('開いているコメントの欄は、同じボタンを押すと閉じ、ボタンの名前と押した印が戻る', async () => {
    await renderFrame(frameServer())
    await screen.findByText('doc body')
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'コメントの欄を出す' })))
    expect(await screen.findByRole('complementary', { name: 'コメント' })).toBeTruthy()
    const hide = screen.getByRole('button', { name: 'コメントの欄を隠す' })
    expect(hide.getAttribute('aria-pressed')).toBe('true')
    await press(() => fireEvent.click(hide))
    expect(screen.queryByRole('complementary', { name: 'コメント' })).toBeNull()
    const show = screen.getByRole('button', { name: 'コメントの欄を出す' })
    expect(show.getAttribute('aria-pressed')).toBe('false')
  })

  test('「…」のリンクをコピーは、文書の URL を写す', async () => {
    const copied = fakeClipboard()
    await renderFrame(frameServer())
    await screen.findByText('doc body')
    const menu = await openMore()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'リンクをコピー' })))
    expect(await screen.findByText('リンクをコピーしました')).toBeTruthy()
    expect(copied).toEqual(['http://localhost/d/d1'])
  })
})

describe('ページの幅（T2b-13。D22。文書に付く）', () => {
  test('本文を直せる人は「…」から、ふつう・広い・いっぱいを選べる。選ぶと文書に保存し、画面にもすぐ出る', async () => {
    const server = frameServer({ artifact: withRole('editor') })
    await renderFrame(server)
    await screen.findByText('doc body')
    const menu = await openMore()
    const items = within(menu).getAllByRole('menuitemradio')
    expect(items.map((x) => x.textContent)).toEqual(['ふつう', '広い', 'いっぱい'])
    expect(within(menu).getByRole('menuitemradio', { name: 'ふつう' }).getAttribute('aria-checked')).toBe('true')
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: '広い' })))
    await waitFor(() => expect(childFrame.current?.artifact?.pageWidth).toBe('wide'))
    const put = server.calls.find((c) => c.method === 'PUT' && c.path === '/api/artifacts/d1/page-width')
    expect(put?.body).toEqual({ pageWidth: 'wide' })
    expect(put?.idempotencyKey).toBeTruthy()
    expect(server.store.artifact.pageWidth).toBe('wide')
    const again = await openMore()
    expect(within(again).getByRole('menuitemradio', { name: '広い' }).getAttribute('aria-checked')).toBe('true')
  })

  test('断られたら元の幅に戻し、理由を知らせる', async () => {
    const server = frameServer({ artifact: withRole('editor', { pageWidth: 'full' }) })
    await renderFrame(server)
    await screen.findByText('doc body')
    server.store.refuseNext = { status: 403, error: 'forbidden' }
    const menu = await openMore()
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'ふつう' })))
    await waitFor(() => expect(childFrame.current?.artifact?.pageWidth).toBe('full'))
    expect(await screen.findByText(/ページの幅を変えられませんでした/)).toBeTruthy()
  })

  for (const role of ['viewer', 'commenter'] as const) {
    test(`${role}: 出さない`, async () => {
      await renderFrame(frameServer({ artifact: withRole(role) }))
      await screen.findByText('doc body')
      const menu = await openMore()
      expect(within(menu).queryByRole('menuitemradio')).toBeNull()
      expect(within(menu).queryByText('ページの幅')).toBeNull()
    })
  }

  test('「閲覧する」を選んだ編集の人には出さない', async () => {
    await renderFrame(frameServer({ artifact: withRole('editor') }))
    await screen.findByText('doc body')
    await press(() =>
      fireEvent.keyDown(screen.getByRole('button', { name: '編集中。編集と閲覧を切り替える' }), { key: 'Enter' }),
    )
    const modes = await screen.findByRole('menu')
    await press(() =>
      fireEvent.click(within(modes).getByRole('menuitemradio', { name: '閲覧する（打ちまちがいを防ぐ）' })),
    )
    const menu = await openMore()
    expect(within(menu).queryByText('ページの幅')).toBeNull()
  })

  test('ボードには出さない', async () => {
    await renderFrame(frameServer({ artifact: info({ id: 'b1', kind: 'board' }) }), '/b/b1')
    await screen.findByText('doc body')
    const menu = await openMore()
    expect(within(menu).queryByText('ページの幅')).toBeNull()
  })
})

describe('スマホの幅の帯（2026-12-11。題が3字しか見えなかった直し）', () => {
  function narrowScreen(narrow: boolean) {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: narrow,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    return () => {
      window.matchMedia = original
    }
  }

  test('狭い画面では、コメントのボタンを帯から外し、「そのほかの操作」の先頭に入れる', async () => {
    const restore = narrowScreen(true)
    try {
      await renderFrame(frameServer())
      await screen.findByText('doc body')
      expect(screen.queryByRole('button', { name: 'コメントの欄を出す' })).toBeNull()
      const menu = await openMore()
      const item = within(menu).getByRole('menuitemcheckbox', { name: 'コメント' })
      expect(item.getAttribute('aria-checked')).toBe('false')
      await press(() => fireEvent.click(item))
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      const again = await openMore()
      expect(within(again).getByRole('menuitemcheckbox', { name: 'コメント' }).getAttribute('aria-checked')).toBe(
        'true',
      )
    } finally {
      restore()
    }
  })

  test('狭い画面では、題のメニューの先頭に題の全文を出す（広い画面では出さない）', async () => {
    const restore = narrowScreen(true)
    try {
      await renderFrame(frameServer())
      await screen.findByText('doc body')
      const menu = await openTitleMenu()
      expect(within(menu).getByTestId('title-menu-full').textContent).toBe('在庫しらべの報告')
    } finally {
      restore()
    }
  })

  test('広い画面では、コメントのボタンは帯に残り、メニューに入れない', async () => {
    const restore = narrowScreen(false)
    try {
      await renderFrame(frameServer())
      await screen.findByText('doc body')
      expect(screen.getByRole('button', { name: 'コメントの欄を出す' })).toBeTruthy()
      const menu = await openMore()
      expect(within(menu).queryByRole('menuitemcheckbox', { name: 'コメント' })).toBeNull()
      expect(screen.queryByTestId('title-menu-full')).toBeNull()
    } finally {
      restore()
    }
  })
})

describe('開いたことの記録（左のメニューの「最近使ったもの」）', () => {
  test('中身を開けたら、1回だけ PUT /opened を送る（重複を防ぐ鍵は付けない）', async () => {
    resetNoteOpened()
    const server = frameServer()
    await renderFrame(server)
    await screen.findByText('doc body')
    const sent = server.calls.filter((call) => call.path === '/api/artifacts/d1/opened')
    expect(sent.map((call) => call.method)).toEqual(['PUT'])
    expect(sent[0].idempotencyKey).toBeNull()
  })

  test('開けなかった（見られない）ときは送らない', async () => {
    resetNoteOpened()
    const server = frameServer()
    server.store.fail = 404
    await renderFrame(server)
    await screen.findByRole('heading', { level: 1, name: 'この文書は見られません' })
    expect(server.calls.some((call) => call.path.endsWith('/opened'))).toBe(false)
  })

  test('同じものの読み直しは、間を空けるまで送り直さない。ほかのものは送る', () => {
    resetNoteOpened()
    const sent: string[] = []
    const before = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      sent.push(String(input))
      return new Response(null, { status: 204 })
    }) as typeof fetch
    try {
      noteOpened('a', 1000)
      noteOpened('a', 1000 + OPENED_RESEND_MS - 1)
      noteOpened('b', 2000)
      noteOpened('a', 3000)
      noteOpened('a', 3000 + OPENED_RESEND_MS)
      expect(sent).toEqual([
        '/api/artifacts/a/opened',
        '/api/artifacts/b/opened',
        '/api/artifacts/a/opened',
        '/api/artifacts/a/opened',
      ])
    } finally {
      globalThis.fetch = before
    }
  })
})
