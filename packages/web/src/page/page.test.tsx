// TP-4: ページの画面（index.tsx・page-view.tsx・source-editor.tsx・toolbar.tsx）。偽の部屋（doc/testing.tsx）と本物の外枠で描く。
// 本物の枠と中身の Worker・2人の同時の打鍵・エージェントの書き換えは、e2e/page-screen.spec.ts。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { PAGE_RULES_TARGET } from '@app/shared'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { setLocale } from '@/i18n'
import { CREATABLE_KINDS, FILTER_KINDS, artifactPathFor, kindOfPath } from '@/lib/kinds'
import { setContentOriginForTest } from '@/doc/diagram/render'
import { fakeRooms, settle } from '@/doc/testing'
import { RoomFactoryContext } from '@/doc/use-room'
import { ArtifactLayout } from '@/shell/topbar'
import { frameServer, info, press, unnamedButtons, withRole } from '@/shell/topbar/testing'
import type { PageFrame, PageFrameEvents, PageFrameInput } from './frame-host'
import { Component as PageScreen } from './index'
import { PageToolbar, type PageToolbarProps } from './toolbar'
import { LINK_QUEUE_MAX, PageView, isFirefox, setPageMountForTest } from './page-view'
import { overSourceLimit } from './source-editor'
import { ApiError } from '@/lib/api'
import { creatableKinds } from '@/shell/list/creatable'
import { failureReason } from '@/shell/list/api'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  setContentOriginForTest(undefined)
})

async function renderPage(server: ReturnType<typeof frameServer>, rooms: ReturnType<typeof fakeRooms>) {
  globalThis.fetch = server.fetcher
  const router = createMemoryRouter(
    [{ id: 'artifact', Component: ArtifactLayout, children: [{ path: '/p/:id', Component: PageScreen }] }],
    { initialEntries: ['/p/p1'] },
  )
  await act(async () => {
    render(
      <RoomFactoryContext.Provider value={rooms.factory}>
        <RouterProvider router={router} />
      </RoomFactoryContext.Provider>,
    )
  })
  await settle()
}

async function open(role: 'owner' | 'viewer' = 'owner', source = '<h1>hi</h1>') {
  // 枠は描かない（中身のオリジンが無い配置）。枠そのものは下の PageView のテストと e2e で見る。
  setContentOriginForTest(null)
  const rooms = fakeRooms()
  const artifact =
    role === 'owner'
      ? info({ id: 'p1', kind: 'page', title: '' })
      : withRole('viewer', { id: 'p1', kind: 'page', title: '' })
  await renderPage(frameServer({ artifact }), rooms)
  const room = rooms.last
  await act(async () => {
    room.doc.transact(() => room.doc.getText('source').insert(0, source), 'remote')
  })
  await room.connect(role, role === 'owner')
  await settle(30)
  return { rooms, room }
}

const sourceField = () => screen.getByRole('textbox', { name: 'ページのソース' }) as HTMLTextAreaElement
/** 帯の「ソース」で、ソースの欄を開く（はじめはだれでも「見る」だけ。2026-12-06）。 */
const showSource = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'ソース' }))
  })
  await settle()
}

describe('ページの画面', () => {
  test('ページの決まりの版を名乗り、部屋を待ってから、帯・ソース・絵の所を出す', async () => {
    setContentOriginForTest(null)
    const rooms = fakeRooms()
    await renderPage(frameServer({ artifact: info({ id: 'p1', kind: 'page', title: '' }) }), rooms)
    expect(rooms.last.options.rulesVersion).toBe(PAGE_RULES_TARGET)
    expect(screen.getByRole('heading', { level: 1, name: '無題のページ' })).toBeTruthy()
    expect(screen.getByText('ページを用意しています…')).toBeTruthy()
    await act(async () => {
      rooms.last.doc.getText('source').insert(0, '<p>x</p>')
    })
    await rooms.last.connect('owner', true)
    await settle(30)
    expect(screen.getByRole('toolbar', { name: 'ページの道具' })).toBeTruthy()
    // 直せる人も、はじめは「見る」だけ。「両方を並べる」の札は無い（2026-12-06 本人の指示）。
    expect(screen.getByRole('button', { name: '見る' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'ソース' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: '両方を並べる' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'ページのソース' })).toBeNull()
    // 中身のオリジンが無い配置: 絵は描かず、理由を出す。ソースは読める。
    expect(screen.getByText('ページを描く場所が設定されていません')).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()
    await showSource()
    expect(screen.getByRole('button', { name: 'ソース' }).getAttribute('aria-pressed')).toBe('true')
    expect(sourceField().value).toBe('<p>x</p>')
    // ソースを見ている間は、絵の所を出さない（並べない）。
    expect(screen.queryByText('ページを描く場所が設定されていません')).toBeNull()
    expect(unnamedButtons()).toEqual([])
  })

  test('打った字が部屋の文字に入り、相手の変更が欄に出る（カーソルはずれる）', async () => {
    const { room } = await open('owner', 'abc')
    await showSource()
    const field = sourceField()
    field.focus()
    field.setSelectionRange(3, 3)
    await act(async () => {
      field.value = 'abcd'
      field.setSelectionRange(4, 4)
      fireEvent.input(field)
    })
    expect(room.doc.getText('source').toString()).toBe('abcd')
    field.setSelectionRange(2, 2)
    await act(async () => {
      room.doc.transact(() => room.doc.getText('source').insert(0, 'XY'), 'remote')
    })
    expect(field.value).toBe('XYabcd')
    expect(field.selectionStart).toBe(4)
  })

  test('ソースを直して「見る」に戻ると、待たずに今の中身を描く。応答しないで捨てた絵は、戻っても走らせ直さない', async () => {
    const fake = fakeMount()
    setContentOriginForTest('http://127.0.0.1:9')
    setPageMountForTest(fake.mount)
    try {
      const rooms = fakeRooms()
      await renderPage(frameServer({ artifact: info({ id: 'p1', kind: 'page', title: '' }) }), rooms)
      const room = rooms.last
      await act(async () => {
        room.doc.transact(() => room.doc.getText('source').insert(0, '<p>a</p>'), 'remote')
      })
      await room.connect('owner', true)
      await settle(30)
      expect(fake.made.map((f) => f.input.source)).toEqual(['<p>a</p>'])
      await showSource()
      expect(document.querySelector('[data-testid="page-view"]')).toBeNull()
      await act(async () => {
        const field = sourceField()
        field.value = '<p>b</p>'
        fireEvent.input(field)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '見る' }))
      })
      await settle()
      expect(fake.made.at(-1)?.input.source).toBe('<p>b</p>')
      // この絵が応答しないで捨てられた（自動の描き直しも止まる）。ソースを見てから戻っても、同じ絵は走らせない。
      const count = fake.made.length
      await act(async () => fake.made.at(-1)?.events.onFailed?.('unresponsive'))
      await settle()
      expect(screen.getByRole('button', { name: '自動で描き直す' }).getAttribute('aria-pressed')).toBe('false')
      await showSource()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '見る' }))
      })
      await settle()
      expect(fake.made.length).toBe(count)
      expect(screen.getByRole('alert').textContent).toContain('このページは応答していません')
      // 「描き直す」を押せば、描く。
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /^描き直す/ }))
      })
      await settle()
      expect(fake.made.length).toBe(count + 1)
    } finally {
      setPageMountForTest(null)
    }
  })

  test('形のメニューで、部屋の形が変わる', async () => {
    const { room } = await open()
    const button = screen.getByRole('button', { name: '形: HTML' })
    await press(() => fireEvent.keyDown(button, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    const item = within(menu).getByRole('menuitemradio', { name: 'React' })
    await act(async () => {
      fireEvent.click(item)
    })
    await settle()
    expect(room.doc.getMap('page').get('format')).toBe('react')
    expect(screen.getByRole('button', { name: '形: React' })).toBeTruthy()
  })

  test('読むだけの人: ソースは読めるが直せない。形は札だけ', async () => {
    const { room } = await open('viewer', '<b>x</b>')
    // 読むだけの人は、はじめは「見る」だけ。
    expect(screen.getByRole('button', { name: '見る' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('textbox', { name: 'ページのソース' })).toBeNull()
    await fire(() => fireEvent.click(screen.getByRole('button', { name: 'ソース' })))
    const field = sourceField()
    expect(field.readOnly).toBe(true)
    expect(field.value).toBe('<b>x</b>')
    await act(async () => {
      field.value = 'changed'
      fireEvent.input(field)
    })
    expect(room.doc.getText('source').toString()).toBe('<b>x</b>')
    expect(field.value).toBe('<b>x</b>')
    expect(screen.queryByRole('button', { name: /^形:/ })).toBeNull()
    expect(screen.getByTestId('page-format').textContent).toContain('HTML')
  })

  test('ソースの字は、本体の画面で HTML にならない', async () => {
    await open('owner', '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>')
    await showSource()
    await settle(30)
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
    expect(document.querySelector('img[src="x"]')).toBeNull()
    expect(document.querySelectorAll('script').length).toBe(0)
  })

  test('1 MiB を越える貼り付けは入れずに理由を出す', async () => {
    expect(overSourceLimit('a'.repeat(1024 * 1024))).toBe(false)
    expect(overSourceLimit('a'.repeat(1024 * 1024 + 1))).toBe(true)
    expect(overSourceLimit('あ'.repeat(349_526))).toBe(true)
    const { room } = await open('owner', '')
    await showSource()
    const field = sourceField()
    await act(async () => {
      field.value = 'a'.repeat(1024 * 1024 + 1)
      fireEvent.input(field)
    })
    expect(room.doc.getText('source').length).toBe(0)
    expect(screen.getByText(/ソースは 1 MiB までです/).getAttribute('role')).toBe('alert')
  })
})

describe('ページの帯の目立ち方（2026-12-14）', () => {
  const props = (over: Partial<PageToolbarProps>): PageToolbarProps => ({
    format: 'html',
    canType: true,
    onFormat() {},
    mode: 'view',
    onMode() {},
    auto: false,
    onAuto() {},
    onRedraw() {},
    stale: false,
    showLabels: false,
    onEscape() {},
    ...over,
  })

  test('形は絵だけ（名前は読み上げと乗せたとき）。ソースが変わったら、描き直すの絵に点だけ出す', () => {
    const { rerender } = render(<PageToolbar {...props({ stale: true })} />)
    const format = screen.getByRole('button', { name: '形: HTML' })
    expect(format.textContent).toBe('')
    expect(format.getAttribute('title')).toBe('形: HTML')
    const redraw = screen.getByRole('button', { name: '描き直す（ソースが変わりました）' })
    expect(redraw.textContent).toBe('')
    expect(within(redraw).getByTestId('page-stale-dot')).toBeTruthy()
    rerender(<PageToolbar {...props({ stale: false })} />)
    expect(screen.getByRole('button', { name: '描き直す' })).toBeTruthy()
    expect(screen.queryByTestId('page-stale-dot')).toBeNull()
  })

  test('文字を出す設定なら、形の名前も出す', () => {
    render(<PageToolbar {...props({ showLabels: true })} />)
    expect(screen.getByRole('button', { name: '形: HTML' }).textContent).toBe('形: HTML')
  })
})

describe('組織がページを切ったとき（TC-3）', () => {
  test('作るメニューからページを外す。設定が読めなければ全部出す。作るのを断られたら理由を出す', () => {
    expect(creatableKinds({ pagesEnabled: false })).not.toContain('page')
    expect(creatableKinds({ pagesEnabled: false })).toContain('doc')
    expect(creatableKinds({ pagesEnabled: true })).toContain('page')
    expect(creatableKinds(null)).toContain('page')
    expect(failureReason(new ApiError(403, 'pages_off'))).toBe('この組織では、管理者がページを止めています。')
    expect(failureReason(new ApiError(403, 'forbidden'))).toBe('この操作の権限がありません。')
  })
})

describe('種類の表', () => {
  test('ページの道は /p/<id>。作るメニューと絞り込みに出る', () => {
    expect(artifactPathFor('page', 'a b')).toBe('/p/a%20b')
    expect(kindOfPath('/p/x')).toBe('page')
    expect(CREATABLE_KINDS).toContain('page')
    expect(FILTER_KINDS).toContain('page')
  })
})

// ---------------------------------------------------------------------------------------------
// 絵（PageView）: 枠の立て方を偽にして、絵の差し替え・失敗・エラー・リンクを確かめる
// ---------------------------------------------------------------------------------------------

interface FakeFrame extends PageFrame {
  input: PageFrameInput
  events: PageFrameEvents
}

function fakeMount() {
  const made: FakeFrame[] = []
  const mount = (input: PageFrameInput): PageFrame => {
    const element = document.createElement('iframe')
    element.className = input.className ?? ''
    // 本物と同じく、枠を絵の所に置く（読み込みはしない: src を付けない）。
    input.parent.append(element)
    let disposed = false
    const frame: FakeFrame = {
      element,
      input,
      events: input.events,
      dispose() {
        disposed = true
        element.remove()
      },
      get disposed() {
        return disposed
      },
    }
    made.push(frame)
    return frame
  }
  return { made, mount }
}

async function renderView(props: Partial<Parameters<typeof PageView>[0]> = {}) {
  const fake = fakeMount()
  const reloads: number[] = []
  const base = {
    contentOrigin: 'http://127.0.0.1:9',
    format: 'html' as const,
    source: '<p>a</p>',
    title: 'デモ',
    mount: fake.mount,
    reload: () => reloads.push(1),
    ...props,
  }
  const view = render(<PageView {...base} />)
  await settle()
  const rerender = async (next: Partial<Parameters<typeof PageView>[0]>) => {
    await act(async () => view.rerender(<PageView {...base} {...next} />))
    await settle()
  }
  return { ...fake, reloads, view, rerender }
}

const stage = () => document.querySelector('.page-stage') as HTMLElement
const fire = async (fn: () => void) => {
  await act(async () => fn())
  await settle()
}

describe('ページの絵', () => {
  test('新しい枠は描けるまで見えず、描けたら古い枠を捨てる', async () => {
    const r = await renderView()
    expect(r.made).toHaveLength(1)
    const first = r.made[0]
    expect(first.input.title).toBe('ページの中身: デモ')
    expect(first.element.classList.contains('page-frame-pending')).toBe(true)
    await fire(() => first.events.onRendered?.())
    expect(first.element.classList.contains('page-frame-pending')).toBe(false)
    expect(stage().dataset.state).toBe('shown')

    await r.rerender({ source: '<p>b</p>' })
    const second = r.made[1]
    expect(second.input.source).toBe('<p>b</p>')
    // 描けるまで、古い枠は残る。
    expect(first.disposed).toBe(false)
    await fire(() => second.events.onRendered?.())
    expect(first.disposed).toBe(true)
    expect(stage().querySelectorAll('iframe')).toHaveLength(1)
  })

  test('指で触る画面: 見せている枠の高さを中身に合わせる。描けるまでの枠の高さは使わない', async () => {
    const r = await renderView({ fit: true })
    expect(stage().dataset.fit).toBe('')
    const first = r.made[0]
    await fire(() => first.events.onHeight?.(900))
    expect(stage().style.minHeight).toBe('')
    await fire(() => {
      first.events.onRendered?.()
      first.events.onHeight?.(2764)
    })
    expect(stage().style.minHeight).toBe('2764px')

    await r.rerender({ source: '<p>b</p>' })
    const second = r.made[1]
    await fire(() => second.events.onHeight?.(5000))
    expect(stage().style.minHeight).toBe('2764px')
    // 短い絵に描き直せば縮む（新しい枠は、決まった高さの見えない枠で測る）。
    await fire(() => {
      second.events.onRendered?.()
      second.events.onHeight?.(500)
    })
    expect(stage().style.minHeight).toBe('500px')
    // 失敗の知らせを出す間は、高さを合わせない。
    await fire(() => second.events.onFailed?.('moved'))
    expect(stage().style.minHeight).toBe('')
  })

  test('指で触る画面: 枠の高さで伸び続ける中身は、合わせるのをやめて元の動きに戻す。描き直せば、また合わせる', async () => {
    const r = await renderView({ fit: true })
    const first = r.made[0]
    await fire(() => {
      first.events.onRendered?.()
      first.events.onHeight?.(2700)
    })
    for (const h of [4700, 6700, 8700, 10700, 12700, 14700]) await fire(() => first.events.onHeight?.(h))
    expect(stage().style.minHeight).toBe('')
    expect(stage().dataset.fit).toBeUndefined()

    await r.rerender({ source: '<p>b</p>' })
    await fire(() => {
      r.made[1].events.onRendered?.()
      r.made[1].events.onHeight?.(1200)
    })
    expect(stage().dataset.fit).toBe('')
    expect(stage().style.minHeight).toBe('1200px')
  })

  test('指で触る画面: 幅が変わったら測り直す。知らせが来なければ、前の高さに戻す', async () => {
    const r = await renderView({ fit: true })
    await fire(() => {
      r.made[0].events.onRendered?.()
      r.made[0].events.onHeight?.(2764)
    })
    const width = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width + 200 })
    try {
      await fire(() => window.dispatchEvent(new Event('resize')))
      expect(stage().style.minHeight).toBe('')
      await fire(() => new Promise((done) => setTimeout(done, 350)))
      expect(stage().style.minHeight).toBe('2764px')
      // 高さだけの変化（アドレスバーの出入り）は数えない。
      await fire(() => window.dispatchEvent(new Event('resize')))
      expect(stage().style.minHeight).toBe('2764px')
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    }
  })

  test('指で触る画面: 下まで動かした後の描き直しは、測る枠を見えている所に置き、描けたら元に戻す', async () => {
    const r = await renderView({ fit: true })
    await fire(() => {
      r.made[0].events.onRendered?.()
      r.made[0].events.onHeight?.(3000)
    })
    const height = window.innerHeight
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    const box = stage().getBoundingClientRect
    stage().getBoundingClientRect = () => ({ top: -1500, height: 3000 }) as DOMRect
    try {
      await r.rerender({ source: '<p>b</p>' })
      const second = r.made[1]
      expect(second.element.style.top).toBe('1500px')
      await fire(() => {
        second.events.onRendered?.()
        second.events.onHeight?.(500)
      })
      expect(second.element.style.top).toBe('')
      // 箱の下の端より下には置かない（測る枠が箱からはみ出さない）。
      stage().getBoundingClientRect = () => ({ top: -2900, height: 3000 }) as DOMRect
      await r.rerender({ source: '<p>c</p>' })
      expect(r.made[2].element.style.top).toBe('2200px')
    } finally {
      stage().getBoundingClientRect = box
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
    }
  })

  test('マウスの画面: 枠の中で動かす（高さを合わせない）', async () => {
    const r = await renderView({ fit: false })
    expect(stage().dataset.fit).toBeUndefined()
    await fire(() => {
      r.made[0].events.onRendered?.()
      r.made[0].events.onHeight?.(2764)
    })
    expect(stage().style.minHeight).toBe('')
  })

  test('古い枠からのエラーとリンクは、新しい枠を立てた時から捨てる', async () => {
    const r = await renderView()
    const first = r.made[0]
    await fire(() => first.events.onRendered?.())
    await r.rerender({ source: '<p>b</p>' })
    await fire(() => {
      first.events.onError?.('old error')
      first.events.onLink?.('https://old.example.com/')
    })
    expect(screen.queryByTestId('page-errors')).toBeNull()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  test('エラーは文字としてだけ出す（HTML にしない）', async () => {
    const r = await renderView()
    await fire(() => {
      r.made[0].events.onRendered?.()
      r.made[0].events.onError?.('<img src=x onerror="window.__pwned=3">TypeError: boom')
    })
    const toggle = screen.getByRole('button', { name: /エラー 1 件/ })
    // ボタンの名前は、件数の文（中に状態の役割を入れない: 入れると名前から外れる）。
    expect(toggle.querySelector('[role]')).toBeNull()
    expect(unnamedButtons()).toEqual([])
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await fire(() => fireEvent.click(toggle))
    const list = screen.getByRole('list', { name: 'ページのエラー' })
    expect(list.textContent).toContain('<img src=x onerror="window.__pwned=3">TypeError: boom')
    expect(list.querySelector('img')).toBeNull()
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined()
  })

  test('リンクは確かめてから新しいタブで開く。待ちは3つまで', async () => {
    const opened: unknown[][] = []
    const realOpen = window.open
    window.open = ((...args: unknown[]) => {
      opened.push(args)
      return null
    }) as typeof window.open
    try {
      const r = await renderView()
      await fire(() => {
        r.made[0].events.onRendered?.()
        for (let i = 0; i < 6; i++) r.made[0].events.onLink?.(`https://site${i}.example.com/p`)
      })
      const dialog = screen.getByRole('alertdialog')
      expect(dialog.textContent).toContain('外のサイトを開きます: site0.example.com')
      expect(screen.getByTestId('page-link-url').textContent).toBe('https://site0.example.com/p')
      await fire(() => fireEvent.click(screen.getByRole('button', { name: '開く' })))
      expect(opened).toEqual([['https://site0.example.com/p', '_blank', 'noopener,noreferrer']])
      // 次の待ち（2つめ、3つめ）まで。4つめ以降は捨てた。
      let seen = 1
      while (screen.queryByRole('alertdialog')) {
        await fire(() => fireEvent.click(screen.getByRole('button', { name: 'やめる' })))
        seen++
        if (seen > 10) break
      }
      expect(seen).toBe(LINK_QUEUE_MAX)
      expect(opened).toHaveLength(1)
    } finally {
      window.open = realOpen
    }
  })

  test('移動した枠: 全部捨てて理由を出し、待ちのリンクも消す', async () => {
    const r = await renderView()
    await fire(() => {
      r.made[0].events.onRendered?.()
      r.made[0].events.onLink?.('https://a.example.com/')
    })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    await fire(() => r.made[0].events.onFailed?.('moved'))
    expect(screen.getByRole('alert').textContent).toContain('このページは別の場所へ移動しようとしたので、止めました')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(r.made[0].disposed).toBe(true)
  })

  test('応答しない枠: 「画面を読み込み直す」を出し、押すと読み直す', async () => {
    const failures: unknown[] = []
    const r = await renderView({ onFailure: (f) => failures.push(f) })
    await fire(() => r.made[0].events.onFailed?.('unresponsive'))
    expect(screen.getByRole('alert').textContent).toContain('このページは応答していません')
    await fire(() => fireEvent.click(screen.getByRole('button', { name: '画面を読み込み直す' })))
    expect(r.reloads).toEqual([1])
    expect(failures.at(-1)).toBe('unresponsive')
    // Firefox でない窓には「ブラウザーを開き直す」を出さない（Chrome は読み直しで戻る）。
    expect(screen.queryByTestId('page-unresponsive-firefox')).toBeNull()
  })

  test('応答しないまま「見る」に戻った絵: 枠を立てずに理由を出し続け、ソースか合図が変われば描く', async () => {
    const failures: unknown[] = []
    const r = await renderView({ heldFailure: 'unresponsive', onFailure: (f) => failures.push(f) })
    expect(r.made).toHaveLength(0)
    expect(screen.getByRole('alert').textContent).toContain('このページは応答していません')
    expect(screen.getByRole('button', { name: '画面を読み込み直す' })).toBeTruthy()
    expect(failures).toEqual([])
    await r.rerender({ heldFailure: 'unresponsive', renderToken: 1 })
    expect(r.made).toHaveLength(1)
    expect(failures).toEqual([null])
  })

  test('応答しない枠（Firefox）: 「描けないときは、ブラウザーを開き直してください」を足す。ほかの失敗には出さない', async () => {
    const r = await renderView({ firefox: true })
    await fire(() => r.made[0].events.onFailed?.('unresponsive'))
    const alert = screen.getByRole('alert')
    expect(within(alert).getByTestId('page-unresponsive-firefox').textContent).toBe(
      'Firefox では、読み込み直しても次のページが描けないことがあります。描けないときは、ブラウザーを開き直してください。',
    )
    expect(within(alert).getByRole('button', { name: '画面を読み込み直す' })).toBeTruthy()
    cleanup()
    const moved = await renderView({ firefox: true })
    await fire(() => moved.made[0].events.onFailed?.('moved'))
    expect(screen.queryByTestId('page-unresponsive-firefox')).toBeNull()
    cleanup()
    setLocale('en')
    const en = await renderView({ firefox: true })
    await fire(() => en.made[0].events.onFailed?.('unresponsive'))
    expect(screen.getByTestId('page-unresponsive-firefox').textContent).toBe(
      'In Firefox, the next page may still not draw after a reload. If it does not, quit and reopen the browser.',
    )
  })

  test('isFirefox: Gecko の Firefox だけ（Chrome・Edge・Safari・iOS の Firefox は違う）', () => {
    const ua = {
      firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:159.0) Gecko/20100101 Firefox/159.0',
      firefoxAndroid: 'Mozilla/5.0 (Android 15; Mobile; rv:159.0) Gecko/159.0 Firefox/159.0',
      chrome:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
      edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
      safari:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15',
      firefoxIos:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/159.0 Mobile/15E148 Safari/605.1.15',
    }
    expect(isFirefox(ua.firefoxMac)).toBe(true)
    expect(isFirefox(ua.firefoxAndroid)).toBe(true)
    expect(isFirefox(ua.chrome)).toBe(false)
    expect(isFirefox(ua.edge)).toBe(false)
    expect(isFirefox(ua.safari)).toBe(false)
    expect(isFirefox(ua.firefoxIos)).toBe(false)
  })

  test('空のソース・中身のオリジンが無いときは、枠を立てない。閉じたら枠を捨てる', async () => {
    const empty = await renderView({ source: '' })
    expect(empty.made).toHaveLength(0)
    expect(screen.getByText('まだ中身がありません')).toBeTruthy()
    cleanup()
    const none = await renderView({ contentOrigin: null })
    expect(none.made).toHaveLength(0)
    cleanup()
    const live = await renderView()
    live.view.unmount()
    expect(live.made.every((f) => f.disposed)).toBe(true)
  })
})
