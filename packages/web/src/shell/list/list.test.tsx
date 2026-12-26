import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { artifact, fakeServer, ME, press, renderShell, unnamedButtons } from './testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

// 左のメニューのスター（50件まで）の読みは除く。ホームの「スター」のタブは 24 件ずつ読むので、こちらに入る。
const isNavStars = (path: string) => path.includes('filter=starred') && path.includes('limit=50')
const listCalls = (server: ReturnType<typeof fakeServer>) =>
  server.calls.filter(
    (call) => call.method === 'GET' && call.path.startsWith('/api/artifacts?') && !isNavStars(call.path),
  )

async function openMenu(title: string) {
  const trigger = screen.getAllByRole('button', { name: `${title} のメニュー` })[0]
  await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
  return screen.findByRole('menu')
}

describe('一覧の画面（C1: 型のタイルから作る、一覧）', () => {
  test('大きな題、タイル3つ、絞り込みのタブ、カードが出る。題は文書・ボードの道へのリンク', async () => {
    const server = fakeServer({
      items: [
        artifact({ id: 'd1', title: '在庫しらべの報告' }),
        artifact({ id: 'b1', kind: 'board', title: 'ふりかえり' }),
      ],
    })
    await renderShell(server)
    expect(screen.getByRole('heading', { level: 1, name: '一覧' })).toBeTruthy()
    for (const name of ['文書', 'ホワイトボード', 'エージェントから作る']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy()
    }
    expect(screen.getByRole('tab', { name: 'すべて' }).getAttribute('aria-selected')).toBe('true')
    const doc = await screen.findByRole('link', { name: '在庫しらべの報告' })
    expect(doc.getAttribute('href')).toBe('/d/d1')
    expect(screen.getByRole('link', { name: 'ふりかえり' }).getAttribute('href')).toBe('/b/b1')
    // 種類は、色ではなく絵の名前（読み上げ）でも伝わる。
    expect(screen.getAllByRole('img', { name: 'ホワイトボード' }).length).toBeGreaterThan(0)
  })

  test('絵だけのボタンにも全部名前がある（読み上げの名前と、乗せたときの名前が同じ）', async () => {
    const server = fakeServer({
      items: [artifact({ title: '報告', starred: true, sharing: 'link' })],
      folders: [{ id: 'f1', orgId: 'org', name: '社内', parentId: null }],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '報告' })
    expect(unnamedButtons()).toEqual([])
    for (const name of [
      '絞る・並べ替え',
      'タイル表示',
      'リスト表示',
      '報告 のメニュー',
      'メニューを閉じる',
      'フォルダを作る',
      '知らせを閉じる',
    ]) {
      const button = screen.getAllByRole('button', { name })[0]
      expect(button.getAttribute('title')).toBe(name)
    }
    expect(screen.getByRole('img', { name: '見られる人: リンクを知っている人' })).toBeTruthy()
    expect(screen.getAllByRole('img', { name: 'スター付き' }).length).toBeGreaterThan(0)
    // リスト表示に替えても同じ。
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
    expect(await screen.findByRole('table')).toBeTruthy()
    expect(unnamedButtons()).toEqual([])
  })

  // fix 5（SPEC v03 の T1-5b の決め）: 見られる人は4値。持ち主でない人の行は「—」のまま。
  test('見られる人は4値（自分だけ／指名した人／組織の全員／リンクを知っている人）。持ち主でなければ「—」', async () => {
    const server = fakeServer({
      items: [
        artifact({ title: 'ひとり', sharing: 'private' }),
        artifact({ title: '指名', sharing: 'shared' }),
        artifact({ title: '組織', sharing: 'org' }),
        artifact({ title: 'リンク', sharing: 'link' }),
        artifact({
          title: 'ほかの人の',
          role: 'editor',
          owner: { id: 'u-other', name: 'みお', avatarUrl: null },
          sharing: undefined,
        }),
      ],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: 'ひとり' })
    // タイル: 広げているものだけに印（自分だけには付けない）。
    for (const who of ['指名した人', '組織の全員', 'リンクを知っている人']) {
      expect(screen.getByRole('img', { name: `見られる人: ${who}` })).toBeTruthy()
    }
    expect(screen.queryByRole('img', { name: '見られる人: 自分だけ' })).toBeNull()
    // リスト: 行ごとに言葉で。
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
    const table = await screen.findByRole('table')
    const rowOf = (title: string) => within(table).getByRole('link', { name: title }).closest('tr') as HTMLElement
    expect(within(rowOf('ひとり')).getByText('自分だけ')).toBeTruthy()
    expect(within(rowOf('指名')).getByText('指名した人')).toBeTruthy()
    expect(within(rowOf('組織')).getByText('組織の全員')).toBeTruthy()
    expect(within(rowOf('リンク')).getByText('リンクを知っている人')).toBeTruthy()
    expect(within(rowOf('ほかの人の')).getByText('—')).toBeTruthy()
    expect(within(rowOf('ほかの人の')).queryByText('組織の全員')).toBeNull()
  })

  // T2a-11（SPEC v05 の T2a-11 の行、v04 付録B の A1）: 最後に直した人と、人かエージェントかの印。
  test('最後に直した人: エージェントは四角い印と「エージェント」の札と、頼んだ人の名前。人は丸い印と名前。記録が無ければ持ち主', async () => {
    const server = fakeServer({
      items: [
        artifact({
          title: 'エージェントが直した',
          role: 'viewer',
          sharing: undefined,
          owner: { id: 'u-other', name: 'みお', avatarUrl: null },
          lastEditedBy: {
            kind: 'agent',
            userId: 'u-asker',
            name: 'さき',
            avatarUrl: null,
            agentName: 'Claude Desktop',
          },
          lastEditedAt: '2026-11-21T00:00:00.000Z',
        }),
        artifact({
          title: '人が直した',
          lastEditedBy: { kind: 'person', userId: 'u-other', name: 'みお', avatarUrl: null },
          lastEditedAt: '2026-11-21T00:00:00.000Z',
        }),
        artifact({
          title: '自分が頼んだ',
          lastEditedBy: { kind: 'agent', userId: ME.id, name: ME.name, avatarUrl: null, agentName: null },
          lastEditedAt: '2026-11-21T00:00:00.000Z',
        }),
        artifact({ title: '前からある', owner: { id: 'u-old', name: 'ゆう', avatarUrl: null } }),
      ],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: 'エージェントが直した' })
    const check = (scope: HTMLElement, title: string, row: (el: HTMLElement) => HTMLElement) => {
      const el = row(within(scope).getByRole('link', { name: title }))
      return el
    }
    for (const view of ['grid', 'list'] as const) {
      if (view === 'list') await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
      const scope = view === 'list' ? await screen.findByRole('table') : document.body
      const row = (el: HTMLElement) => (view === 'list' ? el.closest('tr') : el.closest('article')) as HTMLElement
      const agent = check(scope, 'エージェントが直した', row)
      // 読み上げは1文（頼んだ人とエージェントの名前）。見た目は名前と札（札にエージェントの名前の吹き出し）。
      expect(within(agent).getByText('さき が頼んだエージェント「Claude Desktop」')).toBeTruthy()
      expect(within(agent).getByText('エージェント').getAttribute('title')).toBe('Claude Desktop')
      expect(within(agent).getByText('さき').getAttribute('aria-hidden')).toBe('true')
      expect(within(agent).queryByText('みお') === null).toBe(true)
      const person = check(scope, '人が直した', row)
      expect(within(person).getByText('みお')).toBeTruthy()
      expect(within(person).queryByText('エージェント') === null).toBe(true)
      expect(within(check(scope, '自分が頼んだ', row)).getByText('自分 が頼んだエージェント')).toBeTruthy()
      expect(within(check(scope, '前からある', row)).getByText('ゆう')).toBeTruthy()
      // 時は、最後に直した時（記録が無ければ、最後に変わった時）。
      expect(agent.querySelector('time')?.getAttribute('dateTime')).toBe('2026-11-21T00:00:00.000Z')
      expect(check(scope, '前からある', row).querySelector('time')?.getAttribute('dateTime')).toBe(
        '2026-11-20T00:00:00.000Z',
      )
    }
    // メールは、どこにも出ない。
    expect(document.body.textContent?.includes('@example.com')).toBe(false)
  })

  test('タイルの「文書」で作ると、すぐその文書が開く（冪等キーつき）', async () => {
    const server = fakeServer()
    const { router } = await renderShell(server)
    await screen.findByText('まだ何もありません')
    await press(() => fireEvent.click(screen.getByRole('button', { name: /^文書/ })))
    await waitFor(() => expect(router.state.location.pathname).toBe('/d/new-one'))
    const post = server.calls.find((call) => call.method === 'POST' && call.path === '/api/artifacts')
    expect(post?.body).toEqual({ kind: 'doc' })
    expect(post?.idempotencyKey).toBeTruthy()
  })

  test('種類の色（2026-12-06）: 札の地と絵、一覧の行の絵、メニューの絵が、どこでも同じ種類で同じ色。エージェントは灰のまま', async () => {
    const server = fakeServer({ items: [artifact({ id: 'b1', kind: 'board', title: 'ふりかえり' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: 'ふりかえり' })
    const face = (name: string) =>
      screen.getByRole('button', { name: new RegExp(`^${name}`) }).querySelector('[data-slot="new-tile-face"]')
        ?.className ?? ''
    expect(face('文書')).toContain('bg-(--color-kind-doc-wash)')
    expect(face('文書')).toContain('text-(--color-kind-doc)')
    expect(face('ホワイトボード')).toContain('bg-(--color-kind-board-wash)')
    expect(face('ホワイトボード')).toContain('text-(--color-kind-board)')
    // 種類ではない「エージェントから作る」は、今までの灰の地。
    expect(face('エージェントから作る')).toContain('bg-(--color-bg-sunken)')
    expect(face('エージェントから作る')).not.toContain('--color-kind-')
    // 一覧の行の種類の絵も、同じ色。名前（読み上げ）は今どおり。
    const icons = screen.getAllByRole('img', { name: 'ホワイトボード' })
    expect(icons.some((icon) => icon.className.includes('text-(--color-kind-board)'))).toBe(true)
    // 「新しく作る」のメニューの絵も、同じ色。
    await press(() => fireEvent.keyDown(screen.getByRole('button', { name: '新しく作る' }), { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    const item = within(menu).getByRole('menuitem', { name: 'ホワイトボード' })
    expect(item.querySelector('svg')?.getAttribute('class') ?? '').toContain('text-(--color-kind-board)')
  })

  test('「新しく作る」のメニューからホワイトボードを作れる', async () => {
    const server = fakeServer()
    const { router } = await renderShell(server)
    await screen.findByText('まだ何もありません')
    const trigger = screen.getByRole('button', { name: '新しく作る' })
    await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'ホワイトボード' })))
    await waitFor(() => expect(router.state.location.pathname).toBe('/b/new-one'))
  })

  test('作れなかったら、理由を出して、画面はそのまま', async () => {
    const server = fakeServer()
    const { router } = await renderShell(server)
    await screen.findByText('まだ何もありません')
    server.store.fail = 429
    await press(() => fireEvent.click(screen.getByRole('button', { name: /^ホワイトボード/ })))
    expect(await screen.findByText(/操作が多すぎます/)).toBeTruthy()
    expect(router.state.location.pathname).toBe('/')
  })

  test('絞り込みのタブは ← → で動き、動いた先で読み直す', async () => {
    const other = { id: 'u-other', name: 'みお', avatarUrl: null }
    const server = fakeServer({
      items: [
        artifact({ title: '自分の' }),
        artifact({ title: '共有の', owner: other, role: 'viewer', sharing: undefined }),
      ],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '共有の' })
    const all = screen.getByRole('tab', { name: 'すべて' })
    all.focus()
    await press(() => fireEvent.keyDown(all, { key: 'ArrowRight' }))
    const mine = screen.getByRole('tab', { name: '自分のもの' })
    expect(document.activeElement).toBe(mine)
    expect(mine.getAttribute('aria-selected')).toBe('true')
    expect(mine.getAttribute('tabindex')).toBe('0')
    expect(all.getAttribute('tabindex')).toBe('-1')
    await waitFor(() => expect(screen.queryByRole('link', { name: '共有の' })).toBeNull())
    expect(listCalls(server).at(-1)?.path).toContain('filter=mine')
    await press(() => fireEvent.keyDown(mine, { key: 'ArrowRight' }))
    await screen.findByRole('link', { name: '共有の' })
    expect(listCalls(server).at(-1)?.path).toContain('filter=shared')
    // いちばん右は「スター」（SPEC_projects T1）。End で動く。
    const shared = screen.getByRole('tab', { name: '共有されたもの' })
    await press(() => fireEvent.keyDown(shared, { key: 'End' }))
    expect(screen.getByRole('tab', { name: 'スター' }).getAttribute('aria-selected')).toBe('true')
    await waitFor(() => expect(listCalls(server).at(-1)?.path).toContain('filter=starred'))
  })

  test('「スター」のタブ: スターを付けたものだけを出す（SPEC_projects T1）', async () => {
    const server = fakeServer({ items: [artifact({ title: '印あり', starred: true }), artifact({ title: '印なし' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '印なし' })
    await press(() => fireEvent.click(screen.getByRole('tab', { name: 'スター' })))
    await waitFor(() => expect(screen.queryByRole('link', { name: '印なし' })).toBeNull())
    const results = document.getElementById('results') as HTMLElement
    expect(within(results).getByRole('link', { name: '印あり' })).toBeTruthy()
    expect(listCalls(server).at(-1)?.path).toContain('filter=starred')
    // 決まった並びは「スターを付けた順」（SPEC_projects 4.4）。並びを送らず、口の決まった並びにまかせる。
    expect(listCalls(server).at(-1)?.path).not.toContain('sort=')
    await press(() => fireEvent.keyDown(screen.getByRole('button', { name: '絞る・並べ替え' }), { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitemradio', { name: 'スターを付けた順' }).getAttribute('aria-checked')).toBe(
      'true',
    )
    // ほかの並びを選んだら、「新しく直した順」でも送る（送らないと、スターを付けた順になる）。
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: '新しく直した順' })))
    await waitFor(() => expect(listCalls(server).at(-1)?.path).toContain('sort=updated'))
    expect(screen.getByRole('button', { name: '絞る・並べ替え（変えてあります）' })).toBeTruthy()
    // ほかのタブへ移ると、並びはそのタブの決まった並びに戻り、「スターを付けた順」は出ない。
    await press(() => fireEvent.click(screen.getByRole('tab', { name: 'すべて' })))
    await waitFor(() => expect(listCalls(server).at(-1)?.path).not.toContain('filter=starred'))
    expect(listCalls(server).at(-1)?.path).not.toContain('sort=')
    await press(() => fireEvent.keyDown(screen.getByRole('button', { name: '絞る・並べ替え' }), { key: 'Enter' }))
    expect(
      within(await screen.findByRole('menu')).queryByRole('menuitemradio', { name: 'スターを付けた順' }),
    ).toBeNull()
  })

  test('「スター」のタブが空なら「星を付けると、ここに出ます。」（SPEC_projects 4.3）', async () => {
    const server = fakeServer({ items: [artifact({ title: '印なし' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '印なし' })
    await press(() => fireEvent.click(screen.getByRole('tab', { name: 'スター' })))
    expect(await screen.findByText('星を付けると、ここに出ます。')).toBeTruthy()
    expect(screen.queryByRole('link', { name: '印なし' })).toBeNull()
  })

  test('探す: Enter ですぐ探す。0件なら「見つかりませんでした」と、絞り込みを外すボタン', async () => {
    const server = fakeServer({ items: [artifact({ title: '在庫の報告' }), artifact({ title: '見積もり' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '見積もり' })
    const box = screen.getByRole('searchbox', { name: '題から探す' })
    await press(() => fireEvent.change(box, { target: { value: '在庫' } }))
    await press(() => fireEvent.submit(box.closest('form') as HTMLFormElement))
    await waitFor(() => expect(screen.queryByRole('link', { name: '見積もり' })).toBeNull())
    expect(screen.getByRole('link', { name: '在庫の報告' })).toBeTruthy()
    expect(listCalls(server).at(-1)?.path).toContain(`q=${encodeURIComponent('在庫')}`)

    await press(() => fireEvent.change(box, { target: { value: 'ない言葉' } }))
    await press(() => fireEvent.submit(box.closest('form') as HTMLFormElement))
    expect(await screen.findByText('見つかりませんでした')).toBeTruthy()
    expect(screen.getByText('「ない言葉」に合うものはありません。')).toBeTruthy()
    await press(() => fireEvent.click(screen.getByRole('button', { name: '絞り込みを外す' })))
    await screen.findByRole('link', { name: '見積もり' })
    expect((box as HTMLInputElement).value).toBe('')
  })

  test('絞る・並べ替え: 種類と並びを変えると、その条件で読み直す。変えてあることは名前でも分かる', async () => {
    const server = fakeServer({ items: [artifact({ title: '文書A' }), artifact({ kind: 'board', title: 'ボードB' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: 'ボードB' })
    await press(() => fireEvent.keyDown(screen.getByRole('button', { name: '絞る・並べ替え' }), { key: 'Enter' }))
    const menu = await screen.findByRole('menu')
    await press(() => fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'ホワイトボードだけ' })))
    await waitFor(() => expect(screen.queryByRole('link', { name: '文書A' })).toBeNull())
    expect(listCalls(server).at(-1)?.path).toContain('kind=board')
    expect(screen.getByRole('button', { name: '絞る・並べ替え（変えてあります）' })).toBeTruthy()
  })

  test('タイル／リストの切り替えは覚えている（最初はタイル）。リストは表の形', async () => {
    const server = fakeServer({
      items: [artifact({ title: '報告', folderId: 'f1' })],
      folders: [{ id: 'f1', orgId: 'org', name: '見本の案件', parentId: null }],
    })
    const first = await renderShell(server)
    await screen.findByRole('link', { name: '報告' })
    expect(screen.getByRole('button', { name: 'タイル表示' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('table')).toBeNull()
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
    const table = await screen.findByRole('table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['名前', '種類', 'フォルダ', '最後に直した人', '見られる人', '操作'])
    expect(within(table).getByRole('rowheader', { name: /報告/ })).toBeTruthy()
    await waitFor(() => expect(within(table).getByText('見本の案件')).toBeTruthy())
    expect(within(table).getByText('自分だけ')).toBeTruthy()
    first.view.unmount()
    await renderShell(server)
    expect(await screen.findByRole('table')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'リスト表示' }).getAttribute('aria-pressed')).toBe('true')
  })

  test('空のときは、タイルと「エージェントから作る」の手引き（MCP の接続先）', async () => {
    await renderShell(fakeServer())
    expect(await screen.findByRole('heading', { name: 'まだ何もありません' })).toBeTruthy()
    expect(screen.getByText(/作ったものは、共有するまで自分だけが見られます。/)).toBeTruthy()
    // TA-1: 手順1は URL を足すこと（鍵を作れとは言わない）。URL には写すボタン。キーは下に小さく。
    const steps = screen.getAllByRole('listitem').map((item) => item.textContent ?? '')
    const first = steps.find((text) => text.includes('MCP の接続先')) ?? ''
    expect(first).toContain('次の URL を足す')
    expect(first).not.toContain('鍵')
    expect(screen.getByText(`${location.origin}/mcp`)).toBeTruthy()
    expect(screen.getByRole('button', { name: '写す' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '設定を開く' }).getAttribute('href')).toBe('/settings#settings-agents')
    expect(screen.getByRole('link', { name: 'API キー（設定）' }).getAttribute('href')).toBe('/settings#settings-keys')
  })

  test('読めなかったら「一覧を読めませんでした」と「つなぎ直す」。押すと読み直す', async () => {
    const server = fakeServer({ items: [artifact({ title: '戻ってきた' })] })
    server.store.fail = 503
    await renderShell(server)
    expect(await screen.findByText('一覧を読めませんでした')).toBeTruthy()
    server.store.fail = 0
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'つなぎ直す' })))
    expect(await screen.findByRole('link', { name: '戻ってきた' })).toBeTruthy()
  })

  test('続きがあれば「続きを見る」で足す', async () => {
    const items = Array.from({ length: 30 }, (_, index) => artifact({ title: `項目${index + 1}` }))
    const server = fakeServer({ items, pageSize: 24 })
    await renderShell(server)
    await screen.findByRole('link', { name: '項目24' })
    expect(screen.queryByRole('link', { name: '項目25' })).toBeNull()
    expect(screen.getByText('24 件を表示しています。続きがあります。')).toBeTruthy()
    await press(() => fireEvent.click(screen.getByRole('button', { name: '続きを見る' })))
    expect(await screen.findByRole('link', { name: '項目30' })).toBeTruthy()
    expect(screen.getByText('30 件を表示しています。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '続きを見る' })).toBeNull()
  })
})

describe('カードのメニュー（C2・C8）', () => {
  test('持ち主には、開く・リンクのコピー・複製・移動・スター・ごみ箱へ が出る', async () => {
    await renderShell(fakeServer({ items: [artifact({ title: '報告' })] }))
    await screen.findByRole('link', { name: '報告' })
    const menu = await openMenu('報告')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['開く', 'リンクをコピー', '複製する', 'フォルダへ移す', 'スターを付ける', 'ごみ箱へ'])
  })

  test('閲覧の人には、移動とごみ箱へ を出さない（できない操作を見せない）', async () => {
    const owner = { id: 'u-other', name: 'みお', avatarUrl: null }
    await renderShell(
      fakeServer({ items: [artifact({ title: '見るだけ', role: 'viewer', owner, sharing: undefined })] }),
    )
    await screen.findByRole('link', { name: '見るだけ' })
    const menu = await openMenu('見るだけ')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['開く', 'リンクをコピー', '複製する', 'スターを付ける'])
  })

  test('複製すると、元を記録した写しが一覧に出る（C8）', async () => {
    const server = fakeServer({ items: [artifact({ id: 'src', title: '元の文書' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '元の文書' })
    const menu = await openMenu('元の文書')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '複製する' })))
    expect(await screen.findByRole('link', { name: '元の文書（複製）' })).toBeTruthy()
    expect(await screen.findByText('「元の文書」を複製しました')).toBeTruthy()
    const post = server.calls.find((call) => call.path === '/api/artifacts/src/duplicate')
    expect(post?.method).toBe('POST')
    expect(post?.idempotencyKey).toBeTruthy()
    expect(server.store.items[0].copiedFrom).toEqual({ artifactId: 'src', version: 1 })
  })

  test('スターを付けると、カードと左のメニューに出る（C2。SPEC_projects T1 で、ピン留めから名前替え）', async () => {
    const server = fakeServer({ items: [artifact({ id: 'p', title: '留める' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '留める' })
    expect(screen.queryByRole('heading', { name: 'スター' })).toBeNull()
    const menu = await openMenu('留める')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'スターを付ける' })))
    expect(await screen.findByText('スターを付けました')).toBeTruthy()
    expect(await screen.findByRole('heading', { name: 'スター' })).toBeTruthy()
    const nav = screen.getAllByRole('navigation', { name: 'メニュー' })[0]
    expect(
      within(nav)
        .getByRole('link', { name: /留める/ })
        .getAttribute('href'),
    ).toBe('/d/p')
    expect(server.calls.some((call) => call.method === 'PUT' && call.path === '/api/artifacts/p/star')).toBe(true)
  })

  // 直し H（止め置きの台帳の (イ)。Glance の stars.test.ts「starring POSTs and unstarring DELETEs the same path」の
  // 外す側）: 外すのは、同じ道への DELETE が1回だけ。左のメニューからも消える。
  test('スターを外すと、同じ道への DELETE が1回だけ出て、左のメニューから消える（C2）', async () => {
    const server = fakeServer({ items: [artifact({ id: 'p', title: '外す', starred: true })] })
    await renderShell(server)
    const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]
    expect(await within(nav()).findByRole('heading', { name: 'スター' })).toBeTruthy()
    expect(within(nav()).getByRole('link', { name: /外す/ }).getAttribute('href')).toBe('/d/p')
    const menu = await openMenu('外す')
    expect(within(menu).queryByRole('menuitem', { name: 'スターを付ける' })).toBeNull()
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'スターを外す' })))
    expect(await screen.findByText('スターを外しました')).toBeTruthy()
    await waitFor(() => expect(within(nav()).queryByRole('heading', { name: 'スター' })).toBeNull())
    expect(within(nav()).queryByRole('link', { name: /外す/ })).toBeNull()
    const starCalls = server.calls.filter((call) => call.path === '/api/artifacts/p/star')
    expect(starCalls.map((call) => call.method)).toEqual(['DELETE'])
    expect(starCalls[0].idempotencyKey).toBeTruthy()
  })

  test('名前替えの知らせ: 左の「スター」の所に1回だけ出て、閉じると次からは出ない（SPEC_projects 4.4）', async () => {
    const server = fakeServer({ items: [artifact({ id: 's', title: '星', starred: true })] })
    const notice = 'ピン留めは「スター」に名前が変わりました。'
    const first = await renderShell(server)
    const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]
    expect(await within(nav()).findByText(notice)).toBeTruthy()
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: '知らせを閉じる' })))
    expect(within(nav()).queryByText(notice)).toBeNull()
    first.view.unmount()
    // 開き直しても、もう出ない（閉じたことはこのブラウザーに覚える）。
    await renderShell(server)
    expect(await within(nav()).findByRole('heading', { name: 'スター' })).toBeTruthy()
    expect(within(nav()).queryByText(notice)).toBeNull()
  })

  test('フォルダへ移す: 窓で選んで移す。番号（metaRev）を添える（C2）', async () => {
    const server = fakeServer({
      items: [artifact({ id: 'm', title: '移すもの', metaRev: 4 })],
      folders: [{ id: 'f1', orgId: 'org', name: '社内', parentId: null }],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '移すもの' })
    const menu = await openMenu('移すもの')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'フォルダへ移す' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダへ移す' })
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: '社内' })))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '移す' })))
    expect(await screen.findByText('「社内」へ移しました')).toBeTruthy()
    const patch = server.calls.find((call) => call.method === 'PATCH')
    expect(patch?.body).toEqual({ metaRev: 4, folderId: 'f1' })
  })

  test('ごみ箱へ入れると一覧から消え、「元に戻す」で戻る', async () => {
    const server = fakeServer({ items: [artifact({ id: 't', title: '消すもの' }), artifact({ title: '残るもの' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '消すもの' })
    const menu = await openMenu('消すもの')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'ごみ箱へ' })))
    await waitFor(() => expect(screen.queryByRole('link', { name: '消すもの' })).toBeNull())
    expect(server.calls.some((call) => call.method === 'DELETE' && call.path === '/api/artifacts/t')).toBe(true)
    await press(() => fireEvent.click(screen.getByRole('button', { name: '元に戻す' })))
    expect(await screen.findByRole('link', { name: '消すもの' })).toBeTruthy()
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/artifacts/t/restore')).toBe(true)
  })

  test('リンクをコピーは、その文書の URL を写す', async () => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          copied = value
        },
      },
      configurable: true,
    })
    await renderShell(fakeServer({ items: [artifact({ id: 'c', title: 'リンク' })] }))
    await screen.findByRole('link', { name: 'リンク' })
    const menu = await openMenu('リンク')
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'リンクをコピー' })))
    expect(await screen.findByText('リンクをコピーしました')).toBeTruthy()
    expect(copied).toBe('http://localhost/d/c')
  })

  test('持ち主の名前（直した記録の無いもの）: 自分は「自分」、ほかの人は名前', async () => {
    const other = { id: 'u-other', name: 'はるか', avatarUrl: null }
    await renderShell(
      fakeServer({
        items: [artifact({ title: 'A' }), artifact({ title: 'B', owner: other, role: 'editor', sharing: undefined })],
      }),
    )
    await screen.findByRole('link', { name: 'B' })
    // 名前と時は別の要素（間の「・」は飾りの疑似要素）。T2a-11 で、エージェントの札を間に置くために分けた。
    const card = (title: string) => screen.getByRole('link', { name: title }).closest('article') as HTMLElement
    await waitFor(() => expect(within(card('A')).getAllByText('自分').length).toBe(1))
    expect(within(card('B')).getAllByText('はるか').length).toBe(1)
    expect(within(card('A')).queryByText('はるか') === null).toBe(true)
    expect(ME.name).toBe('梅野')
  })
})

// T2b-4（キーボード、D21）と R21（開いたメニューが、一覧の読み直しで外れない）。
describe('一覧のキーボード（T2b-4）と、開いたメニューの間の読み直し（R21）', () => {
  test('R21: メニューが開いている間に条件が変わって読み直しても、メニューとその行はそのまま。閉じたら新しい並びが出る', async () => {
    const server = fakeServer({
      items: [artifact({ id: 'a', title: '見積もり' }), artifact({ id: 'b', title: '報告' })],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '報告' })
    const menu = await openMenu('見積もり')
    // メニューを開いたまま、探す欄の値が変わる（前は、並びが空になって骨組みに替わり、メニューの行ごと消えた）。
    // 開いている間、メニューの外は読み上げから隠れる（Radix）ので、隠れた所も探す。
    const box = screen.getByRole('searchbox', { name: '題から探す', hidden: true })
    const before = listCalls(server).length
    await press(() => fireEvent.change(box, { target: { value: '報告' } }))
    await press(() => fireEvent.submit(box.closest('form') as HTMLFormElement))
    await waitFor(() => expect(listCalls(server).length).toBe(before + 1))
    await press(() => Promise.resolve())
    expect(menu.isConnected).toBe(true)
    expect(screen.getByRole('link', { name: '見積もり', hidden: true })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: '複製する' })).toBeTruthy()
    // 閉じると、読み直した並び（「報告」だけ）が出る。
    await press(() => fireEvent.keyDown(menu, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('link', { name: '見積もり' })).toBeNull())
    expect(screen.getByRole('link', { name: '報告' })).toBeTruthy()
    // 押したボタン（「見積もり のメニュー」）が消えたので、焦点は一覧の欄へ（body に落とさない）。
    await waitFor(() => expect(document.activeElement?.id).toBe('results'))
  })

  test('1文字のキー: D で文書、B でボードを作る。/ で探す欄へ。探す欄の中では字になる', async () => {
    const server = fakeServer({ items: [artifact({ title: '見積もり' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '見積もり' })
    const creates = () => server.calls.filter((call) => call.method === 'POST' && call.path === '/api/artifacts')
    await press(() => fireEvent.keyDown(document.body, { key: '/' }))
    const box = screen.getByRole('searchbox', { name: '題から探す' })
    expect(document.activeElement).toBe(box)
    await press(() => fireEvent.keyDown(box, { key: 'd' }))
    expect(creates()).toHaveLength(0)
    // 修飾キーつき・Shift つきの文字は、1文字のキーではない。
    await press(() => fireEvent.keyDown(document.body, { key: 'd', ctrlKey: true }))
    await press(() => fireEvent.keyDown(document.body, { key: 'D', shiftKey: true }))
    expect(creates()).toHaveLength(0)
    await press(() => fireEvent.keyDown(document.body, { key: 'b' }))
    await waitFor(() => expect(creates()).toHaveLength(1))
    expect(creates()[0]?.body).toMatchObject({ kind: 'board' })
  })

  test('D を速く2回押しても、作るのは1つ（作っている間は次を受けない。レビュー1）', async () => {
    const server = fakeServer({ items: [artifact({ title: '見積もり' })] })
    await renderShell(server)
    await screen.findByRole('link', { name: '見積もり' })
    await press(() => {
      fireEvent.keyDown(document.body, { key: 'd' })
      fireEvent.keyDown(document.body, { key: 'd' })
    })
    await waitFor(() =>
      expect(server.calls.filter((call) => call.method === 'POST' && call.path === '/api/artifacts')).toHaveLength(1),
    )
  })

  test('1文字のキーを切ると、D・B・/ は効かず、タイルと探す欄に aria-keyshortcuts も付かない', async () => {
    const { setSingleKeys } = await import('@/lib/single-keys')
    setSingleKeys(false)
    try {
      const server = fakeServer({ items: [artifact({ title: '見積もり' })] })
      await renderShell(server)
      await screen.findByRole('link', { name: '見積もり' })
      for (const key of ['d', 'b', '/']) await press(() => fireEvent.keyDown(document.body, { key }))
      expect(server.calls.filter((call) => call.method === 'POST')).toHaveLength(0)
      const box = screen.getByRole('searchbox', { name: '題から探す' })
      expect(document.activeElement).not.toBe(box)
      expect(box.getAttribute('aria-keyshortcuts')).toBeNull()
      expect(screen.getByRole('button', { name: /^文書/ }).getAttribute('aria-keyshortcuts')).toBeNull()
    } finally {
      setSingleKeys(true)
    }
  })

  test('表（リスト表示）: ↑↓ で行、←→ で題と「⋯」、Home・End。Shift+F10 でその行のメニュー', async () => {
    const server = fakeServer({
      items: [
        artifact({ id: 'a', title: '一つめ' }),
        artifact({ id: 'b', title: '二つめ' }),
        artifact({ id: 'c', title: '三つめ' }),
      ],
    })
    await renderShell(server)
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
    const table = await screen.findByRole('table')
    const links = within(table).getAllByRole('link')
    const titles = links.map((link) => link.textContent ?? '')
    const link = (i: number) => within(table).getByRole('link', { name: titles[i] })
    const menuButton = (i: number) => within(table).getByRole('button', { name: `${titles[i]} のメニュー` })
    link(0).focus()
    await press(() => fireEvent.keyDown(link(0), { key: 'ArrowDown' }))
    expect(document.activeElement).toBe(link(1))
    await press(() => fireEvent.keyDown(link(1), { key: 'ArrowRight' }))
    expect(document.activeElement).toBe(menuButton(1))
    await press(() => fireEvent.keyDown(menuButton(1), { key: 'End' }))
    expect(document.activeElement).toBe(menuButton(2))
    // 「⋯」の ↓ はメニューを開かず、下の行へ（開くのは Enter・Space・Shift+F10）。最後の行で ↓ を押しても開かない
    // （レビュー1: 前は、下に行が無いと止めず、Radix がメニューを開いた）。
    await press(() => fireEvent.keyDown(menuButton(2), { key: 'ArrowDown' }))
    expect(document.activeElement).toBe(menuButton(2))
    expect(screen.queryByRole('menu')).toBeNull()
    await press(() => fireEvent.keyDown(menuButton(2), { key: 'ArrowUp' }))
    expect(document.activeElement).toBe(menuButton(1))
    await press(() => fireEvent.keyDown(menuButton(1), { key: 'ArrowDown' }))
    expect(document.activeElement).toBe(menuButton(2))
    expect(screen.queryByRole('menu')).toBeNull()
    await press(() => fireEvent.keyDown(menuButton(2), { key: 'ArrowUp' }))
    expect(document.activeElement).toBe(menuButton(1))
    // 最初の行で ↑ も、開かない。
    await press(() => fireEvent.keyDown(menuButton(0), { key: 'ArrowUp' }))
    expect(screen.queryByRole('menu')).toBeNull()
    await press(() => fireEvent.keyDown(menuButton(1), { key: 'Home' }))
    expect(document.activeElement).toBe(menuButton(0))
    await press(() => fireEvent.keyDown(menuButton(0), { key: 'ArrowLeft' }))
    expect(document.activeElement).toBe(link(0))
    await press(() => fireEvent.keyDown(link(0), { key: 'F10', shiftKey: true }))
    expect(await screen.findByRole('menu')).toBeTruthy()
  })
})
