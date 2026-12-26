import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import type { ShareItem } from './api'
import {
  fakeClipboard,
  frameServer,
  personShare,
  press,
  renderFrame,
  unnamedButtons,
  version,
} from '@/shell/topbar/testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const linkShare = (fields: Partial<ShareItem> = {}): ShareItem => ({
  id: 's-link',
  subject: { type: 'link' },
  role: 'viewer',
  version: 'latest',
  expiresAt: null,
  state: 'active',
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
  ...fields,
})

async function openShare() {
  await screen.findByText('doc body')
  await press(() => fireEvent.click(screen.getByRole('button', { name: '共有' })))
  const dialog = await screen.findByRole('dialog', { name: '共有' })
  await within(dialog).findByRole('radio', { name: /足した人だけ/ })
  return dialog
}

const writes = (server: ReturnType<typeof frameServer>) =>
  server.calls.filter((call) => call.method !== 'GET' && call.path !== '/api/notifications/mail')

describe('共有のメニュー（C4、C5、C6、D18a）', () => {
  test('開くと「人を足す」に焦点。最初は自分だけ（「足した人だけ」が選ばれている）', async () => {
    await renderFrame(frameServer())
    const dialog = await openShare()
    await waitFor(() =>
      expect(document.activeElement === within(dialog).getByRole('textbox', { name: '足す人のメールアドレス' })).toBe(
        true,
      ),
    )
    expect(within(dialog).getByText('自分')).toBeTruthy()
    expect(within(dialog).getByText('オーナー')).toBeTruthy()
    expect((within(dialog).getByRole('radio', { name: /足した人だけ/ }) as HTMLInputElement).checked).toBe(true)
    expect(unnamedButtons(dialog)).toEqual([])
  })

  test('人の名前は表示名だけ。名前の無い人は「利用者」。メールは API が返したときだけ（持ち主向け）出す', async () => {
    const server = frameServer({
      shares: [
        personShare({ userId: 'u-haruka', name: 'はるか', email: 'haruka@example.com' }),
        personShare({ userId: 'u-x', name: null, role: 'commenter' }),
        personShare({ userId: 'u-g', name: '外の人', role: 'viewer' }),
      ],
    })
    server.store.shares[2].subject = { type: 'user', userId: 'u-g', name: '外の人', guest: true, removed: false }
    await renderFrame(server)
    const dialog = await openShare()
    expect(within(dialog).getByText('はるか')).toBeTruthy()
    expect(within(dialog).getByText('haruka@example.com')).toBeTruthy()
    expect(within(dialog).getByText('利用者')).toBeTruthy()
    expect(within(dialog).getByText('組織の外')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'はるか の役割: 編集できる' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '利用者 の役割: コメントできる' })).toBeTruthy()
  })

  test('メールで人を足すと、招待を作る（役割つき）。リンクの箱と「招待中（メール）」の行が出る', async () => {
    const server = frameServer()
    await renderFrame(server)
    const dialog = await openShare()
    const input = within(dialog).getByRole('textbox', { name: '足す人のメールアドレス' })
    await press(() => fireEvent.change(input, { target: { value: ' mio@example.com ' } }))
    await press(() =>
      fireEvent.keyDown(within(dialog).getByRole('button', { name: '足す人 の役割: 編集できる' }), { key: 'Enter' }),
    )
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'コメントできる' })))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '足す' })))
    await waitFor(() => expect(writes(server)).toHaveLength(1))
    expect(writes(server)[0].path).toBe(`/api/artifacts/${server.store.artifact.id}/invitations`)
    expect(writes(server)[0].body).toEqual({ email: 'mio@example.com', role: 'commenter' })
    // 作った直後: リンクと、メールが無い配置の文。共有の行は増えない（受けるまで）。
    const box = await within(dialog).findByRole('region', { name: 'mio@example.com を招待しました' })
    expect((within(box).getByRole('textbox', { name: '招待のリンク' }) as HTMLInputElement).value).toBe(
      'http://localhost/invite#token-inv-1',
    )
    expect(within(box).getByText('この配置では、メールは送られません。リンクをコピーして渡してください。')).toBeTruthy()
    expect(within(dialog).getByText('招待中（メール）')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'mio@example.com への招待: コメントできる' })).toBeTruthy()
    expect((input as HTMLInputElement).value).toBe('')
    expect(unnamedButtons(dialog)).toEqual([])
  })

  for (const [mail, text] of [
    ['queued', 'メールで招待を送ります。下のリンクを、自分で渡すこともできます。'],
    ['delayed', 'メールが遅れています。リンクをコピーして渡せます。'],
    ['not_sent', 'メールを送れませんでした。リンクをコピーして渡せます。'],
  ] as const) {
    test(`メールの様子（${mail}）と Access の注意を隠さない`, async () => {
      const server = frameServer({ inviteMail: mail, accessNote: true })
      await renderFrame(server)
      const dialog = await openShare()
      await press(() =>
        fireEvent.change(within(dialog).getByRole('textbox', { name: '足す人のメールアドレス' }), {
          target: { value: 'a@example.com' },
        }),
      )
      await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '足す' })))
      const box = await within(dialog).findByRole('region', { name: 'a@example.com を招待しました' })
      expect(within(box).getByText(text)).toBeTruthy()
      expect(within(box).getByText(/Cloudflare Access の許可リスト/)).toBeTruthy()
    })
  }

  test('招待中の行: リンクを作り直す・取り消す', async () => {
    const server = frameServer({
      invitations: [
        {
          id: 'inv-9',
          kind: 'artifact',
          email: 'sora@example.com',
          role: 'viewer',
          state: 'pending',
          invitedBy: { id: 'u-me', name: null },
          createdAt: '2026-11-28T00:00:00.000Z',
          expiresAt: '2026-12-12T00:00:00.000Z',
        },
      ],
    })
    await renderFrame(server)
    const dialog = await openShare()
    const rowButton = await within(dialog).findByRole('button', { name: 'sora@example.com への招待: 閲覧できる' })
    await press(() => fireEvent.keyDown(rowButton, { key: 'Enter' }))
    let menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'リンクを作り直す' })))
    const box = await within(dialog).findByRole('region', { name: '新しいリンクを作りました。前のリンクは使えません' })
    expect((within(box).getByRole('textbox', { name: '招待のリンク' }) as HTMLInputElement).value).toBe(
      'http://localhost/invite#token-inv-9-again',
    )
    await press(() =>
      fireEvent.keyDown(within(dialog).getByRole('button', { name: /sora@example.com への招待/ }), { key: 'Enter' }),
    )
    menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '招待を取り消す' })))
    await waitFor(() => expect(within(dialog).queryByText('sora@example.com')).toBeNull())
    expect(writes(server).map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/invitations/inv-9/link',
      'DELETE /api/invitations/inv-9',
    ])
  })

  // 付録B の A42: 読み込み中に Enter を押しても、前は何も起きず、キーボードの人が気づけなかった。
  test('共有の一覧を読み込み中に Enter を押すと、理由を欄の下に出す。送らない。読み終えたら消えて、足せる', async () => {
    let release = () => {}
    const server = frameServer()
    server.store.holdShareList = new Promise<void>((resolve) => {
      release = resolve
    })
    await renderFrame(server)
    await screen.findByText('doc body')
    await press(() => fireEvent.click(screen.getByRole('button', { name: '共有' })))
    const dialog = await screen.findByRole('dialog', { name: '共有' })
    expect(within(dialog).getByText('共有の様子を読み込み中…')).toBeTruthy()
    const input = within(dialog).getByRole('textbox', { name: '足す人のメールアドレス' })
    // 空のままの Enter では、何も出さない。
    await press(() => fireEvent.keyDown(input, { key: 'Enter' }))
    expect(within(dialog).queryByText('共有の様子を読み込み中です。読み終わってから足せます。')).toBeNull()
    await press(() => fireEvent.change(input, { target: { value: 'mio@example.com' } }))
    // 変換の途中の Enter は、理由を出す合図にしない（日本語入力）。
    await press(() => fireEvent.keyDown(input, { key: 'Enter', isComposing: true }))
    expect(within(dialog).queryByText('共有の様子を読み込み中です。読み終わってから足せます。')).toBeNull()
    await press(() => fireEvent.keyDown(input, { key: 'Enter' }))
    const hint = within(dialog).getByText('共有の様子を読み込み中です。読み終わってから足せます。')
    expect(hint.getAttribute('role')).toBe('status')
    expect(input.getAttribute('aria-describedby')).toBe(hint.id)
    expect(writes(server)).toEqual([])
    server.store.holdShareList = null
    release()
    await within(dialog).findByRole('radio', { name: /足した人だけ/ })
    await waitFor(() =>
      expect(within(dialog).queryByText('共有の様子を読み込み中です。読み終わってから足せます。')).toBeNull(),
    )
    expect(input.getAttribute('aria-describedby')).toBeNull()
    // 自動では送らない。
    expect(writes(server)).toEqual([])
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '足す' })))
    await waitFor(() => expect(writes(server)).toHaveLength(1))
  })

  test('1日の上限で断られたら、理由を出す', async () => {
    const server = frameServer()
    await renderFrame(server)
    const dialog = await openShare()
    server.store.refuseNext = { status: 429, error: 'invite_limit' }
    await press(() =>
      fireEvent.change(within(dialog).getByRole('textbox', { name: '足す人のメールアドレス' }), {
        target: { value: 'nobody@example.com' },
      }),
    )
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '足す' })))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('今日送れる招待の数を超えました')
  })

  test('人の役割を変える・期限を付ける・外す（どれも meta_rev つき）', async () => {
    const server = frameServer({ shares: [personShare({ userId: 'u-haruka', name: 'はるか' })] })
    await renderFrame(server)
    const dialog = await openShare()
    const roleButton = () => within(dialog).getByRole('button', { name: /^はるか の役割/ })
    await press(() => fireEvent.keyDown(roleButton(), { key: 'Enter' }))
    let menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: '閲覧できる' })))
    await waitFor(() => expect(writes(server)[0]?.body).toEqual({ metaRev: 3, role: 'viewer' }))
    expect(writes(server)[0].path).toBe('/api/shares/s-u-haruka')
    await within(dialog).findByRole('button', { name: 'はるか の役割: 閲覧できる' })

    await press(() => fireEvent.keyDown(roleButton(), { key: 'Enter' }))
    menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: '7日後まで' })))
    await waitFor(() => expect(writes(server)).toHaveLength(2))
    const until = Date.parse((writes(server)[1].body as { expiresAt: string }).expiresAt)
    expect(Math.round((until - Date.now()) / 86_400_000)).toBe(7)
    expect(await within(dialog).findByText(/まで$/)).toBeTruthy()

    await press(() => fireEvent.keyDown(roleButton(), { key: 'Enter' }))
    menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '共有を外す' })))
    await waitFor(() => expect(writes(server)).toHaveLength(3))
    expect(writes(server)[2]).toMatchObject({ method: 'DELETE', path: '/api/shares/s-u-haruka?metaRev=5' })
    await waitFor(() => expect(within(dialog).queryByText('はるか')).toBeNull())
  })

  test('「ほかに見られる人」は、選んだだけでは変えない。「この設定にする」で組織の全員に広げる', async () => {
    const server = frameServer()
    await renderFrame(server)
    const dialog = await openShare()
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: /リンクを知っている人/ })))
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: /組織の全員/ })))
    expect(writes(server)).toHaveLength(0)
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'この設定にする' })))
    await waitFor(() => expect(writes(server)).toHaveLength(1))
    expect(writes(server)[0].body).toEqual({ metaRev: 3, subject: { type: 'org' }, role: 'viewer' })
    expect(await within(dialog).findByRole('button', { name: '組織の全員 の役割: 閲覧できる' })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'この設定にする' })).toBeNull()
  })

  test('公開リンクを作ると、URL とコピーのボタンが出る（URL は /s#印）。閉じて開き直すと、URL は出ず、後からコピーのボタンが出る', async () => {
    const copied = fakeClipboard()
    const server = frameServer()
    await renderFrame(server)
    let dialog = await openShare()
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: /リンクを知っている人/ })))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'この設定にする' })))
    await waitFor(() => expect(writes(server)).toHaveLength(1))
    expect(writes(server)[0].body).toEqual({ metaRev: 3, subject: { type: 'link' }, role: 'viewer', version: 'latest' })
    const url = (await within(dialog).findByRole('textbox', { name: '公開リンクの URL' })) as HTMLInputElement
    expect(url.value).toBe('http://localhost/s#token-s1')
    expect(within(dialog).getByText('この URL は、持ち主だけが、あとでこの窓からもう一度コピーできます。')).toBeTruthy()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '公開リンクをコピー' })))
    expect(copied).toEqual(['http://localhost/s#token-s1'])
    expect(await within(dialog).findByText('コピーしました')).toBeTruthy()

    // Esc で閉じると「共有」に戻り、開き直すと URL は出ない（作り直すことはできる）。
    await press(() => fireEvent.keyDown(dialog, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '共有' })).toBeNull())
    await waitFor(() => expect(document.activeElement === screen.getByRole('button', { name: '共有' })).toBe(true))
    dialog = await openShare()
    expect(within(dialog).queryByRole('textbox', { name: '公開リンクの URL' })).toBeNull()
    expect(within(dialog).getByText(/公開リンクがあります/)).toBeTruthy()
    expect((within(dialog).getByRole('radio', { name: /リンクを知っている人/ }) as HTMLInputElement).checked).toBe(true)
    // 後からコピー（T2b-8）: 押すとサーバーから読み、クリップボードに入れ、欄にも出す。
    expect(server.store.linkReads ?? 0).toBe(0) // 開いただけでは読まない
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '公開リンクの URL をコピー' })))
    await waitFor(() => expect(copied).toEqual(['http://localhost/s#token-s1', 'http://localhost/s#token-s1']))
    expect(server.store.linkReads).toBe(1)
    expect(((await within(dialog).findByRole('textbox', { name: '公開リンクの URL' })) as HTMLInputElement).value).toBe(
      'http://localhost/s#token-s1',
    )
    expect(within(dialog).getByText('コピーしました。')).toBeTruthy()
  })

  test('後からコピーできないリンク（T2b-8 の前に作った）は、ボタンを出さず、作り直しを案内する', async () => {
    const server = frameServer({ shares: [linkShare({ subject: { type: 'link', copyable: false } })] })
    await renderFrame(server)
    const dialog = await openShare()
    expect(within(dialog).queryByRole('button', { name: '公開リンクの URL をコピー' })).toBeNull()
    expect(within(dialog).getByText('公開リンクがあります。URL は作ったときだけ表示されます。')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'リンクを作り直す' })).toBeTruthy()
  })

  test('後からコピーで、クリップボードに入れられないときは、欄から写せると知らせる。断られたら理由を出す', async () => {
    const server = frameServer({ shares: [linkShare({ subject: { type: 'link', copyable: true } })] })
    await renderFrame(server)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    })
    const dialog = await openShare()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '公開リンクの URL をコピー' })))
    expect(await within(dialog).findByText('自動でコピーできませんでした。上の欄から写してください。')).toBeTruthy()
    expect(((await within(dialog).findByRole('textbox', { name: '公開リンクの URL' })) as HTMLInputElement).value).toBe(
      'http://localhost/s#token-s-link',
    )
  })

  test('リンクを作り直すと、新しい URL が出て、前のリンクは取り消す', async () => {
    const server = frameServer({ shares: [linkShare()] })
    await renderFrame(server)
    const dialog = await openShare()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'リンクを作り直す' })))
    await waitFor(() => expect(writes(server)).toHaveLength(2))
    expect(writes(server)[0].body).toMatchObject({ subject: { type: 'link' }, version: 'latest', expiresAt: null })
    expect(writes(server)[1]).toMatchObject({ method: 'DELETE', path: '/api/shares/s-link?metaRev=4' })
    expect(
      ((await within(dialog).findByRole('textbox', { name: '公開リンクの URL' })) as HTMLInputElement).value,
    ).toContain('/s#token-')
  })

  test('見せる版: 「版を選ぶ」から固定の版を選ぶと、その番号に変える。「いつも最新」で戻す', async () => {
    const server = frameServer({ shares: [linkShare()], versions: [version(1), version(2)], current: 2 })
    await renderFrame(server)
    const dialog = await openShare()
    expect(within(dialog).getByRole('button', { name: 'いつも最新' }).getAttribute('aria-pressed')).toBe('true')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '版を選ぶ' })))
    const picker = await within(dialog).findByRole('button', { name: 'リンクで見せる版' })
    await press(() => fireEvent.keyDown(picker, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    const first = await within(menu).findByRole('menuitemradio', { name: /^版 1/ })
    await press(() => fireEvent.click(first))
    await waitFor(() => expect(writes(server)[0]?.body).toEqual({ metaRev: 3, version: 1 }))
    expect(await within(dialog).findAllByText('いまは 版 1')).toBeTruthy()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'いつも最新' })))
    await waitFor(() => expect(writes(server)[1]?.body).toEqual({ metaRev: 4, version: 'latest' }))
  })

  test('「足した人だけ」に戻すと、組織あてとリンクを取り消す（狭める）', async () => {
    const org: ShareItem = { ...linkShare({ id: 's-org' }), subject: { type: 'org' } }
    const server = frameServer({ shares: [org, linkShare()] })
    await renderFrame(server)
    const dialog = await openShare()
    expect((within(dialog).getByRole('radio', { name: /リンクを知っている人/ }) as HTMLInputElement).checked).toBe(true)
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: /足した人だけ/ })))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: 'この設定にする' })))
    await waitFor(() => expect(writes(server)).toHaveLength(2))
    expect(writes(server).map((call) => call.path)).toEqual([
      '/api/shares/s-org?metaRev=3',
      '/api/shares/s-link?metaRev=4',
    ])
    expect(server.store.shares).toEqual([])
  })
})

describe('外部共有がオフのとき（C11、SPEC 4.1）', () => {
  test('「リンクを知っている人」を出さず、理由を出す', async () => {
    await renderFrame(frameServer({ external: false }))
    const dialog = await openShare()
    expect(within(dialog).queryByRole('radio', { name: /リンクを知っている人/ })).toBeNull()
    expect(
      within(dialog).getByText('管理者が、組織の外への共有を止めています。リンクでの共有はできません。'),
    ).toBeTruthy()
    expect(within(dialog).getAllByRole('radio')).toHaveLength(2)
  })

  test('止まっているリンクとゲストへの共有は「止まっています」と文字で出す', async () => {
    const server = frameServer({ external: false, shares: [linkShare()] })
    server.store.shares.push(personShare({ userId: 'u-g', name: '外の人' }))
    server.store.shares[1].subject = { type: 'user', userId: 'u-g', name: '外の人', guest: true, removed: false }
    await renderFrame(server)
    const dialog = await openShare()
    expect(within(dialog).getByText(/公開リンクと、組織の外の人への共有は、止まっています/)).toBeTruthy()
    expect(within(dialog).getByText('止まっています')).toBeTruthy()
    expect(within(dialog).queryByRole('radio', { name: /リンクを知っている人/ })).toBeNull()
    expect((within(dialog).getByRole('radio', { name: /足した人だけ/ }) as HTMLInputElement).checked).toBe(true)
  })
})

describe('プランで止まっている公開リンク（TK-2。SPEC 7.2）', () => {
  test('理由つきで「止まっています（プランの上限）」と文字で出す', async () => {
    await renderFrame(frameServer({ shares: [linkShare({ state: 'paused', pausedBy: 'plan' })] }))
    const dialog = await openShare()
    expect(within(dialog).getByText('止まっています（プランの上限）')).toBeTruthy()
  })
})
