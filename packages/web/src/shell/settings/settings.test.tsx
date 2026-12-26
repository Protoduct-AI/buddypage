// 設定の画面（T1-10）のテスト。SPEC 10.2 の T1-10、7.3、9.1、6.1、4.2、C10。
// Glance の settings-keys.test.tsx（7本）と ApiKeyDialog.test.tsx（6本）を、新しい API の形に合わせて戻したもの
// （題に [upstream] と付けてある）と、T1-10 のために足したもの。
// React の更新を起こす操作は、全部 act の中（press）で行う。時間を待つ書き方はしない。
// 要素が無いことは `=== null` で確かめる（toBeNull が落ちると、happy-dom の要素の書き出しが終わらず、テストが止まるため）。
import { beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { resetPreferences, usePreferences } from '@/lib/preferences'
import { press, unnamedButtons } from '@/shell/list/testing'
import { fakeServer, grant, key, LIMITS, member, ORG, openSettingsTab, renderSettings, T0 } from './testing'

beforeEach(() => {
  resetPreferences()
  localStorage.clear()
  setLocale('ja')
})

const DAY = 86_400_000
const keysTable = () => screen.findByRole('region', { name: 'API キー（上級者向け）' })
const dialog = () => screen.getByRole('dialog')

/** API キーの区切りを開く（生きているキーが無いと、たたんで出る。TA-1）。 */
async function expandKeys() {
  const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
  await waitFor(() => expect(toggle.textContent).toContain('有効なキー'))
  if (toggle.getAttribute('aria-expanded') !== 'true') await press(() => fireEvent.click(toggle))
  return toggle
}

async function openCreate() {
  await expandKeys()
  const button = await screen.findByRole('button', { name: 'キーを作る' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  await press(() => fireEvent.click(button))
  return dialog()
}

// ---------------------------------------------------------------------------------------------
// API キー: 一覧
// ---------------------------------------------------------------------------------------------

describe('API keys — the list', () => {
  beforeEach(() => openSettingsTab('agents'))
  test('[upstream] no keys → the empty state', async () => {
    const server = fakeServer()
    await renderSettings(server)
    expect(await screen.findByText('まだキーはありません。')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: '設定' })).toBeTruthy()
  })

  test('[upstream] a row renders its scopes, expiry, prefix hint and last-used', async () => {
    const server = fakeServer({
      keys: [
        key({ id: 'k1', name: '毎朝のまとめ', scopes: ['artifacts:read', 'sharing:write'], lastUsedAt: T0 + DAY }),
      ],
    })
    await renderSettings(server)
    const row = within(await keysTable()).getByRole('row', { name: /毎朝のまとめ/ })
    expect(within(row).getByText('読む・共有を変える')).toBeTruthy()
    expect(within(row).getByText('appk_k1xxxx…')).toBeTruthy()
    expect(within(row).getByText('使える')).toBeTruthy()
    expect(row.textContent).toContain('2026') // 期限と最後に使った日が出る
    expect(within(row).queryByText('まだ使っていません') === null).toBe(true)
  })

  test('[upstream] a key that has never been used says so rather than an empty cell', async () => {
    await renderSettings(fakeServer({ keys: [key({ id: 'k2', name: '未使用' })] }))
    const row = within(await keysTable()).getByRole('row', { name: /未使用/ })
    expect(within(row).getByText('まだ使っていません')).toBeTruthy()
  })

  test('[upstream] a revoked key STAYS in the list, inert (no revoke), with a text badge', async () => {
    await renderSettings(fakeServer({ keys: [key({ id: 'k3', name: '古い鍵', status: 'revoked', revokedAt: T0 })] }))
    await expandKeys() // 生きているキーが無いので、たたんで出る（TA-1）
    const row = within(await keysTable()).getByRole('row', { name: /古い鍵/ })
    expect(within(row).getByText('取り消し済み')).toBeTruthy()
    expect(within(row).queryByRole('button') === null).toBe(true)
  })

  test('[upstream] an EXPIRED key is inert too: badge shown, revoke withheld', async () => {
    await renderSettings(fakeServer({ keys: [key({ id: 'k4', name: '切れた鍵', status: 'expired' })] }))
    await expandKeys() // 生きているキーが無いので、たたんで出る（TA-1）
    const row = within(await keysTable()).getByRole('row', { name: /切れた鍵/ })
    expect(within(row).getByText('期限切れ')).toBeTruthy()
    expect(within(row).queryByRole('button') === null).toBe(true)
  })

  test('[upstream] revoking asks for confirmation before it issues the DELETE', async () => {
    const server = fakeServer({ keys: [key({ id: 'k5', name: '消す鍵' })] })
    await renderSettings(server)
    await press(() => fireEvent.click(screen.getByRole('button', { name: '消す鍵 を取り消す' })))
    expect(screen.getByRole('alertdialog', { name: '「消す鍵」を取り消しますか' })).toBeTruthy()
    expect(server.calls.some((c) => c.method === 'DELETE')).toBe(false)
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'やめる' })))
    expect(server.calls.some((c) => c.method === 'DELETE')).toBe(false)

    await press(() => fireEvent.click(screen.getByRole('button', { name: '消す鍵 を取り消す' })))
    await press(() =>
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' })),
    )
    expect(server.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/api-keys/k5'])
    expect(await screen.findByText('「消す鍵」を取り消しました')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('取り消し済み')).toBeTruthy())
  })

  test('shows exactly what the server returns (the server lists only my own keys)', async () => {
    const server = fakeServer({ keys: [key({ id: 'a', name: 'A' }), key({ id: 'b', name: 'B' })] })
    await renderSettings(server)
    const rows = within(await keysTable()).getAllByRole('row')
    expect(rows.length).toBe(3) // 見出し＋2
    expect(server.calls.find((c) => c.path === '/api/api-keys')?.method).toBe('GET')
  })

  test('a load failure is told, and can be retried', async () => {
    const server = fakeServer({ keys: [key({ id: 'r', name: '読めた鍵' })] })
    server.store.failReads = 503
    await renderSettings(server)
    expect(await screen.findByText('キーの一覧を読めませんでした')).toBeTruthy()
    server.store.failReads = 0
    const retry = within(await keysTable()).getByRole('button', { name: 'つなぎ直す' })
    await press(() => fireEvent.click(retry))
    expect(await screen.findByRole('row', { name: /読めた鍵/ })).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------------------------
// API キー: 作る（1回だけ見える）
// ---------------------------------------------------------------------------------------------

describe('API keys — creating one (shown once)', () => {
  beforeEach(() => openSettingsTab('agents'))
  test('[upstream] offers exactly the server durations and no free-text date entry', async () => {
    await renderSettings(fakeServer())
    const box = await openCreate()
    const radios = within(box).getAllByRole('radio') as HTMLInputElement[]
    expect(radios.map((r) => Number(r.value))).toEqual(LIMITS.durations)
    expect(radios.find((r) => r.checked)?.value).toBe('90')
    expect(box.querySelector('input[type="date"], input[type="datetime-local"]') === null).toBe(true)
  })

  test('[upstream] defaults to the least privilege the server suggests (read and write only)', async () => {
    await renderSettings(fakeServer())
    const box = await openCreate()
    const checked = (within(box).getAllByRole('checkbox') as HTMLInputElement[])
      .filter((c) => c.checked)
      .map((c) => c.value)
    expect(checked).toEqual(['artifacts:read', 'artifacts:write'])
  })

  test('[upstream] POSTs exactly what the form holds — name, duration and scopes', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const box = await openCreate()
    await press(() => fireEvent.change(within(box).getByLabelText('名前'), { target: { value: '  夜のまとめ ' } }))
    await press(() => fireEvent.click(within(box).getByRole('radio', { name: '30 日' })))
    await press(() => fireEvent.click(within(box).getByRole('checkbox', { name: '書く' })))
    await press(() => fireEvent.click(within(box).getByRole('checkbox', { name: '共有を変える' })))
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    const post = server.calls.find((c) => c.method === 'POST')
    expect(post?.body).toEqual({ name: '夜のまとめ', expiresInDays: 30, scopes: ['artifacts:read', 'sharing:write'] })
  })

  test('[upstream] the scope choice decides what is sent; none chosen is refused before sending', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const box = await openCreate()
    await press(() => fireEvent.change(within(box).getByLabelText('名前'), { target: { value: 'x' } }))
    await press(() => fireEvent.click(within(box).getByRole('checkbox', { name: '読む' })))
    await press(() => fireEvent.click(within(box).getByRole('checkbox', { name: '書く' })))
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    expect(within(box).getByRole('alert').textContent).toContain('少なくとも1つ')
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false)
    await press(() => fireEvent.click(within(box).getByRole('checkbox', { name: 'ごみ箱へ入れる' })))
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    expect(server.calls.find((c) => c.method === 'POST')?.body).toMatchObject({ scopes: ['artifacts:delete'] })
  })

  test('[upstream] the key is shown once with a Copy control; closing and reopening does NOT show it again', async () => {
    const server = fakeServer()
    await renderSettings(server)
    let box = await openCreate()
    await press(() => fireEvent.change(within(box).getByLabelText('名前'), { target: { value: '一度だけ' } }))
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    box = dialog()
    const field = within(box).getByLabelText('新しいキー') as HTMLInputElement
    expect(field.value).toBe('appk_Zz9Yx8SECRETVALUE1')
    expect(field.readOnly).toBe(true)
    expect(within(box).getByRole('button', { name: 'キーをコピー' })).toBeTruthy()
    expect(within(box).getByText(/今しか表示されません/)).toBeTruthy()
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '写しました' })))
    expect(screen.queryByRole('dialog') === null).toBe(true)
    expect(document.body.textContent).not.toContain('SECRETVALUE')
    // 一覧には、頭の部分だけ。
    expect(await screen.findByRole('row', { name: /一度だけ/ })).toBeTruthy()
    expect(document.body.textContent).toContain('appk_Zz9Yx8…')
    // もう一度開いても、元の値は出ない（空の作る窓になる）。
    box = await openCreate()
    expect(within(box).queryByLabelText('新しいキー') === null).toBe(true)
    expect((within(box).getByLabelText('名前') as HTMLInputElement).value).toBe('')
    expect(document.body.textContent).not.toContain('SECRETVALUE')
  })

  test('[upstream] the list row comes from the server and never carries the secret', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const box = await openCreate()
    await press(() => fireEvent.change(within(box).getByLabelText('名前'), { target: { value: 'k' } }))
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    await press(() => fireEvent.click(within(dialog()).getByRole('button', { name: '写しました' })))
    const row = await within(await keysTable()).findByRole('row', { name: /^k/ })
    expect(row.textContent).not.toContain('SECRET')
    expect(server.calls.filter((c) => c.path === '/api/api-keys' && c.method === 'GET').length).toBe(2)
  })

  test('the limit of active keys and a lost answer are explained (re-issue: revoke, then create again)', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const box = await openCreate()
    await press(() => fireEvent.change(within(box).getByLabelText('名前'), { target: { value: 'k' } }))
    server.store.failNext = { status: 409, error: 'api_key_limit' }
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    expect(within(box).getByRole('alert').textContent).toContain('10 個まで')
    server.store.failNext = { status: 503, error: 'database_unavailable' }
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '作る' })))
    expect(within(box).getByRole('alert').textContent).toContain('取り消してから作り直して')
  })
})

// ---------------------------------------------------------------------------------------------
// つないだエージェント
// ---------------------------------------------------------------------------------------------

describe('API keys — reply only and the warning (T2b-2)', () => {
  beforeEach(() => openSettingsTab('agents'))
  const box = () => dialog()
  const checkbox = (name: RegExp) => within(box()).getByRole('checkbox', { name }) as HTMLInputElement
  const checkedValues = () =>
    (within(box()).getAllByRole('checkbox') as HTMLInputElement[]).filter((c) => c.checked).map((c) => c.value)

  test('reply only is offered but not chosen by default; choosing it adds read; removing read removes it', async () => {
    await renderSettings(fakeServer())
    await openCreate()
    expect(checkbox(/^返信だけ/).checked).toBe(false)
    expect(checkbox(/^返信だけ/).getAttribute('aria-describedby')).toBeTruthy()
    expect(box().textContent).toContain('本文は書けません')
    await press(() => fireEvent.click(checkbox(/^読む/)))
    await press(() => fireEvent.click(checkbox(/^書く/)))
    expect(checkedValues()).toEqual([])
    await press(() => fireEvent.click(checkbox(/^返信だけ/)))
    expect(checkedValues()).toEqual(['artifacts:read', 'comments:reply'])
    await press(() => fireEvent.click(checkbox(/^読む/)))
    expect(checkedValues()).toEqual([])
  })

  test('a reply-only key is sent as read + reply', async () => {
    const server = fakeServer()
    await renderSettings(server)
    await openCreate()
    await press(() => fireEvent.change(within(box()).getByLabelText('名前'), { target: { value: '返信係' } }))
    await press(() => fireEvent.click(checkbox(/^書く/)))
    await press(() => fireEvent.click(checkbox(/^返信だけ/)))
    await press(() => fireEvent.click(within(box()).getByRole('button', { name: '作る' })))
    expect(server.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      scopes: ['artifacts:read', 'comments:reply'],
    })
  })

  test('the warning about comment text is shown while Write is chosen, and not otherwise', async () => {
    await renderSettings(fakeServer())
    await openCreate()
    const warning = () => box().querySelector('[data-slot="write-warning"]')
    expect(warning()?.getAttribute('role')).toBe('note')
    expect(warning()?.textContent).toContain('コメントに書かれた文に従って本文を変えることがあります')
    expect(warning()?.textContent).toContain('返信だけ')
    await press(() => fireEvent.click(checkbox(/^書く/)))
    expect(warning() === null).toBe(true)
  })

  test('the list and the connected agents name the reply-only permission', async () => {
    await renderSettings(
      fakeServer({
        keys: [key({ id: 'k1', scopes: ['artifacts:read', 'comments:reply'] })],
        grants: [grant({ id: 'g1', scopes: ['artifacts:read', 'comments:reply'] })],
      }),
    )
    const table = await keysTable()
    expect(table.textContent).toContain('読む・返信だけ')
    const agents = await screen.findByRole('group', { name: 'つないだエージェント' })
    await waitFor(() => expect(agents.textContent).toContain('返信だけ'))
    expect(agents.textContent).not.toContain('comments:reply')
  })
})

describe('connect an agent and where API keys live (TA-1, SPEC v08 2g.3)', () => {
  beforeEach(() => openSettingsTab('agents'))
  const sectionOrder = () =>
    Array.from(document.querySelectorAll('main h2')).map((h) => h.textContent?.replace(/有効なキー.*/, '').trim())

  test('“Connect an agent” comes before API keys; it shows the /mcp URL with a copy button and the reach', async () => {
    await renderSettings(fakeServer())
    const agents = await screen.findByRole('region', { name: 'エージェントをつなぐ' })
    await screen.findByRole('region', { name: 'API キー（上級者向け）' })
    const order = sectionOrder()
    expect(order.indexOf('エージェントをつなぐ')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('エージェントをつなぐ')).toBeLessThan(order.indexOf('API キー（上級者向け）'))
    expect(within(agents).getByText(`${location.origin}/mcp`)).toBeTruthy()
    expect(within(agents).getByRole('button', { name: '写す' })).toBeTruthy()
    expect(agents.textContent).toContain('MCP の接続先に、この URL を足します')
    // 画面には仕組みの名前を書かない（G1）。
    expect(document.querySelector('main')?.textContent?.includes('OAuth')).toBe(false)
  })

  test('the copy button copies only the URL and says so to screen readers; on failure the URL is selected', async () => {
    const written: string[] = []
    const clipboard = {
      writeText: (text: string) => {
        written.push(text)
        return Promise.resolve()
      },
    }
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
    await renderSettings(fakeServer())
    const agents = await screen.findByRole('region', { name: 'エージェントをつなぐ' })
    await press(() => fireEvent.click(within(agents).getByRole('button', { name: '写す' })))
    expect(written).toEqual([`${location.origin}/mcp`])
    await waitFor(() => expect(within(agents).getByRole('status').textContent).toBe('写しました'))
    clipboard.writeText = () => Promise.reject(new Error('denied'))
    await press(() => fireEvent.click(within(agents).getByRole('button', { name: '写す' })))
    await waitFor(() =>
      expect(within(agents).getByRole('status').textContent).toBe('写せませんでした。選んで写してください。'),
    )
    // 写せなかったら、URL の文字が選ばれている（そのまま写せる）。
    expect(window.getSelection()?.toString()).toBe(`${location.origin}/mcp`)
    // 写し板の差し替えを、ほかのテストへ持ち越さない。
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  test('no live key → API keys are folded, with the count in the heading; the create button is not shown', async () => {
    await renderSettings(fakeServer({ keys: [key({ id: 'k9', name: '切れた鍵', status: 'expired' })] }))
    const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
    await waitFor(() => expect(toggle.textContent).toContain('有効なキー 0'))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'キーを作る' }) === null).toBe(true)
    expect((document.getElementById('settings-keys-body') as HTMLElement).hidden).toBe(true)
    await press(() => fireEvent.click(toggle))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'キーを作る' })).toBeTruthy()
  })

  test('one live key → API keys are open', async () => {
    await renderSettings(fakeServer({ keys: [key({ id: 'k1', name: '毎朝のまとめ' })] }))
    const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
    await waitFor(() => expect(toggle.textContent).toContain('有効なキー 1'))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: '毎朝のまとめ を取り消す' })).toBeTruthy()
  })

  test('the key list fails to load → they are open, so “Try again” is not hidden', async () => {
    const server = fakeServer()
    server.store.failReads = 500
    await renderSettings(server)
    const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
    const region = await keysTable()
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'))
    expect(within(region).getByText('キーの一覧を読めませんでした')).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'つなぎ直す' })).toBeTruthy()
  })

  test('#settings-keys opens them even with no live key', async () => {
    await renderSettings(fakeServer(), '/settings#settings-keys')
    const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
    await waitFor(() => expect(toggle.textContent).toContain('有効なキー 0'))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'キーを作る' })).toBeTruthy()
  })

  test('folded, a key can still be revoked with the keyboard only (Enter on the heading, then the revoke button)', async () => {
    const server = fakeServer({ keys: [key({ id: 'k1', name: '毎朝のまとめ' })] })
    await renderSettings(server)
    const toggle = await screen.findByRole('button', { name: /^API キー（上級者向け）/ })
    await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('true'))
    await press(() => fireEvent.click(toggle)) // 人がたたむ
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('有効なキー 1') // たたんでも、数は見える（G4）
    toggle.focus()
    // ボタンなので、Enter・Space で押せる（ブラウザーが click にする。ここでは keyboard の操作を click で表す）。
    expect(toggle.tagName).toBe('BUTTON')
    await press(() => fireEvent.click(toggle))
    const revoke = screen.getByRole('button', { name: '毎朝のまとめ を取り消す' })
    revoke.focus()
    expect(document.activeElement).toBe(revoke)
    await press(() => fireEvent.click(revoke))
    await press(() =>
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' })),
    )
    expect(server.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/api-keys/k1'])
    // 0 になっても、開いたまま（人の前で閉じない）。
    await waitFor(() => expect(toggle.textContent).toContain('有効なキー 0'))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  test('the create-key dialog says that agents people use need no key (G5)', async () => {
    await renderSettings(fakeServer())
    const box = await openCreate()
    expect(box.querySelector('[data-slot="human-note"]')?.textContent).toContain(
      '人が使うエージェントなら、キーは要りません',
    )
  })

  test('a connected agent shows its expiry; one without “stay connected” says “this session only”', async () => {
    await renderSettings(
      fakeServer({
        grants: [
          grant({ id: 'g1', clientName: '下書き係' }),
          grant({ id: 'g2', clientName: '一回係', scopes: ['artifacts:read'] }),
        ],
      }),
    )
    const table = await screen.findByRole('group', { name: 'つないだエージェント' })
    const cells = Array.from(table.querySelectorAll('[data-slot="grant-expiry"]')).map((c) => c.textContent)
    expect(cells[0]).toMatch(/\d{4}.*（使うと延びます）$/)
    expect(cells[1]).toBe('この回だけ')
    expect(within(table).getByRole('columnheader', { name: '期限' })).toBeTruthy()
  })

  test('TA-4 the list says agents stay connected while used; 180+ days gets a mark; the last-used day is also under the name', async () => {
    const now = Date.now()
    await renderSettings(
      fakeServer({
        grants: [
          grant({ id: 'old', clientName: '古い係', createdAt: now - 181 * 86_400_000, lastUsedAt: now - 86_400_000 }),
          grant({ id: 'new', clientName: '新しい係', createdAt: now - 179 * 86_400_000 }),
        ],
      }),
    )
    const agents = await screen.findByRole('region', { name: 'エージェントをつなぐ' })
    expect(agents.querySelector('[data-slot="agents-list-lead"]')?.textContent).toBe(
      '使っている間は、つないだままです。使わなくなったら、取り消してください。',
    )
    const table = await screen.findByRole('group', { name: 'つないだエージェント' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(2)
    const [oldRow, newRow] = rows as [HTMLElement, HTMLElement]
    expect(oldRow.querySelector('[data-slot="grant-long-connected"]')?.textContent).toBe('180 日以上つないでいます')
    expect(newRow.querySelector('[data-slot="grant-long-connected"]')).toBeNull()
    // 名前の下の「最後に使った日」（狭い画面で見える。広い画面では列のほう）。中身は列と同じ。
    const inline = oldRow.querySelector('[data-slot="grant-last-used-inline"]')
    expect(inline?.textContent).toMatch(/^最後に使った日: \d{4}/)
    expect(inline?.className).toContain('min-[521px]:hidden')
    expect(inline?.textContent).toContain(oldRow.querySelector('[data-slot="grant-last-used"]')?.textContent ?? 'x')
    expect(newRow.querySelector('[data-slot="grant-last-used-inline"]')?.textContent).toBe(
      '最後に使った日: まだ使っていません',
    )
  })

  test('TA-4 in English: the expiry says it extends with use, and the 180-day mark and the lead are translated', async () => {
    setLocale('en')
    try {
      const now = Date.now()
      await renderSettings(
        fakeServer({ grants: [grant({ id: 'g1', clientName: 'Drafts', createdAt: now - 200 * 86_400_000 })] }),
      )
      const table = await screen.findByRole('group', { name: 'Connected agents' })
      expect(table.querySelector('[data-slot="grant-expiry"]')?.textContent).toMatch(/\(extends with use\)$/)
      expect(within(table).getByRole('columnheader', { name: 'Valid until' })).toBeTruthy()
      expect(table.querySelector('[data-slot="grant-long-connected"]')?.textContent).toBe('Connected for 180+ days')
      expect(document.querySelector('[data-slot="agents-list-lead"]')?.textContent).toBe(
        'An agent stays connected while it is in use. Revoke it when you stop using it.',
      )
    } finally {
      setLocale('ja')
    }
  })

  test('an org with agents turned off: the notice is shown, and the URL and the list stay', async () => {
    await renderSettings(
      fakeServer({
        // メンバー（管理者でない人）にも、組織の決まりは読める（GET /api/org）。
        org: { ...ORG, role: 'member', canManage: false, settings: { ...ORG.settings, agents: false } },
        grants: [grant({ id: 'g1', clientName: '下書き係' })],
      }),
    )
    const agents = await screen.findByRole('region', { name: 'エージェントをつなぐ' })
    await waitFor(() =>
      expect(agents.querySelector('[data-slot="agents-off"]')?.textContent).toContain(
        'この組織では、エージェントが切られています',
      ),
    )
    expect(within(agents).getByText(`${location.origin}/mcp`)).toBeTruthy()
    expect(await screen.findByRole('button', { name: '下書き係 の許可を取り消す' })).toBeTruthy()
  })

  test('agents on (or no org to read): no notice', async () => {
    await renderSettings(fakeServer({ org: null }))
    const agents = await screen.findByRole('region', { name: 'エージェントをつなぐ' })
    await screen.findByText('まだつないでいません。上の URL をエージェントに足すと、ここに出ます。')
    expect(agents.querySelector('[data-slot="agents-off"]') === null).toBe(true)
  })

  test('English', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ org: { ...ORG, settings: { ...ORG.settings, agents: false } } }))
    const agents = await screen.findByRole('region', { name: 'Connect an agent' })
    expect(agents.textContent).toContain("Add this URL to the agent's MCP connections.")
    expect(within(agents).getByRole('button', { name: 'Copy' })).toBeTruthy()
    await waitFor(() => expect(agents.textContent).toContain('Agents are turned off in this organization'))
    const toggle = await screen.findByRole('button', { name: /^API keys \(advanced\)/ })
    await waitFor(() => expect(toggle.textContent).toContain('Active keys: 0'))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('connected agents', () => {
  beforeEach(() => openSettingsTab('agents'))
  test('lists each agent with where it sends and what it may do; the reach is stated', async () => {
    await renderSettings(
      fakeServer({ grants: [grant({ id: 'g1', clientName: '下書き係' }), grant({ id: 'g2', clientName: null })] }),
    )
    const table = await screen.findByRole('group', { name: 'つないだエージェント' })
    const row = within(table).getByRole('row', { name: /下書き係/ })
    expect(row.textContent).toContain('127.0.0.1:8123')
    expect(row.textContent).toContain('読む・つなぎ続ける')
    expect(within(table).getByRole('row', { name: /名前の無いエージェント/ })).toBeTruthy()
    expect(document.body.textContent).toContain('ほかの人や組織から共有されたものを含む')
  })

  test('revoking asks first, then DELETEs that grant and drops it from the list', async () => {
    const server = fakeServer({ grants: [grant({ id: 'g1', clientName: '下書き係' })] })
    await renderSettings(server)
    const revokeButton = await screen.findByRole('button', { name: '下書き係 の許可を取り消す' })
    await press(() => fireEvent.click(revokeButton))
    expect(server.calls.some((c) => c.method === 'DELETE')).toBe(false)
    await press(() =>
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' })),
    )
    expect(server.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/oauth-grants/g1'])
    expect(
      await screen.findByText('まだつないでいません。上の URL をエージェントに足すと、ここに出ます。'),
    ).toBeTruthy()
  })

  test('a client-supplied name is shown as text only (no markup)', async () => {
    await renderSettings(fakeServer({ grants: [grant({ id: 'g1', clientName: '<img src=x onerror=alert(1)>' })] }))
    const table = await screen.findByRole('group', { name: 'つないだエージェント' })
    expect(table.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(table.querySelector('img') === null).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// 組織: 外部共有のオンオフ（C10）
// ---------------------------------------------------------------------------------------------

describe('external sharing on/off (C10)', () => {
  beforeEach(() => openSettingsTab('rules'))
  test('an admin flips the switch: PATCH with the org id, the switch and the words change', async () => {
    const server = fakeServer({ members: [member({ userId: 'me', isMe: true, role: 'admin' })] })
    await renderSettings(server)
    const toggle = await screen.findByRole('switch', { name: '外部共有' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.textContent).toContain('オン')
    await press(() => fireEvent.click(toggle))
    expect(server.calls.find((c) => c.method === 'PATCH')).toMatchObject({
      path: '/api/org',
      body: { orgId: 'org-1', externalSharingEnabled: false },
    })
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(toggle.textContent).toContain('オフ')
    expect(await screen.findByText('外部共有をオフにしました')).toBeTruthy()
    await press(() => fireEvent.click(toggle))
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
  })

  test('a refused change keeps the switch as it was and says why', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const toggle = await screen.findByRole('switch', { name: '外部共有' })
    server.store.failNext = { status: 503, error: 'maintenance' }
    await press(() => fireEvent.click(toggle))
    expect(await screen.findByText(/保守のため/)).toBeTruthy()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  test('a plain member sees the state as text, with no switch', async () => {
    await renderSettings(fakeServer({ org: { ...ORG, role: 'member', canManage: false } }))
    // R1: 外部共有は「組織の決まり」の「共有」の小見出しの下にある。
    const org = await screen.findByRole('region', { name: '共有' })
    expect(within(org).queryByRole('switch') === null).toBe(true)
    expect(org.textContent).toContain('外部共有')
    expect(screen.getByText('変えられるのは、組織の管理者だけです。')).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------------------------
// メンバー
// ---------------------------------------------------------------------------------------------

const ADMIN_MEMBERS = () => [
  member({ userId: 'boss', name: 'おさ', role: 'owner', email: 'boss@example.com', ownedCount: 0 }),
  member({ userId: 'me', name: 'うめ', role: 'admin', isMe: true, email: 'me@example.com', ownedCount: 1 }),
  member({ userId: 'mio', name: 'みお', role: 'member', email: 'mio@example.com', ownedCount: 3 }),
  member({ userId: 'nameless', name: null, role: 'member', email: 'nn@example.com', ownedCount: 0 }),
  member({ userId: 'guest', name: 'おきゃく', role: 'guest', email: 'g@example.com', ownedCount: 0 }),
  member({ userId: 'sleep', name: 'ねむり', role: 'member', active: false, email: 's@example.com', ownedCount: 0 }),
]

describe('inviting people (TM-2)', () => {
  beforeEach(() => openSettingsTab('members'))
  test('an admin invites by email with a role; the link box says no mail is sent and to add the address to Access', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const section = await screen.findByRole('region', { name: '人を招く' })
    await press(() =>
      fireEvent.change(within(section).getByRole('textbox', { name: '招く人のメールアドレス' }), {
        target: { value: 'New@Example.com' },
      }),
    )
    await press(() =>
      fireEvent.change(within(section).getByRole('combobox', { name: '招く役割' }), { target: { value: 'admin' } }),
    )
    await press(() => fireEvent.click(within(section).getByRole('button', { name: '招待する' })))
    await waitFor(() =>
      expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/org/invitations')?.body).toEqual({
        orgId: 'org-1',
        email: 'New@Example.com',
        role: 'admin',
      }),
    )
    const box = await within(section).findByRole('region', { name: 'New@Example.com を招待しました' })
    expect(within(box).getByText('この配置では、メールは送られません。リンクをコピーして渡してください。')).toBeTruthy()
    expect(within(box).getByText(/Cloudflare Access の許可リスト/)).toBeTruthy()
  })

  test('a plain member does not see the invite section', async () => {
    await renderSettings(fakeServer({ org: { ...ORG, role: 'member', canManage: false }, members: ADMIN_MEMBERS() }))
    await screen.findByRole('region', { name: 'メンバー' })
    expect(screen.queryByRole('region', { name: '人を招く' })).toBeNull()
  })
})

describe('members', () => {
  beforeEach(() => openSettingsTab('members'))
  test('an admin sees names with emails, roles as choices and a named remove button for each person', async () => {
    await renderSettings(fakeServer({ members: ADMIN_MEMBERS() }))
    const table = await screen.findByRole('region', { name: 'メンバー' })
    const mio = within(table).getByRole('row', { name: /みお/ })
    expect(mio.textContent).toContain('mio@example.com')
    expect(mio.textContent).toContain('3 件')
    expect((within(mio).getByRole('combobox', { name: 'みお の役割' }) as HTMLSelectElement).value).toBe('member')
    expect(within(mio).getByRole('button', { name: 'みお を組織から外す' })).toBeTruthy()
    // 名前の無い人は「利用者」（メールは名前の代わりにしない。管理者には、下に添える）。
    const nameless = within(table).getByRole('row', { name: /利用者/ })
    expect(within(nameless).getByRole('combobox', { name: '利用者 の役割' })).toBeTruthy()
    expect(within(table).getByRole('row', { name: /ねむり/ }).textContent).toContain('無効')
    expect(within(table).getByRole('row', { name: /うめ/ }).textContent).toContain('自分')
  })

  test('a plain member sees names and roles, but no emails, no counts and no controls (SPEC 6.1)', async () => {
    await renderSettings(fakeServer({ org: { ...ORG, role: 'member', canManage: false }, members: ADMIN_MEMBERS() }))
    const table = await screen.findByRole('region', { name: 'メンバー' })
    expect(within(table).getByRole('row', { name: /みお/ })).toBeTruthy()
    expect(table.textContent).not.toContain('@example.com')
    expect(within(table).queryByRole('combobox') === null).toBe(true)
    expect(within(table).queryByRole('button') === null).toBe(true)
    expect(within(table).getByRole('row', { name: /利用者/ })).toBeTruthy()
  })

  test('a guest sees neither the org settings nor the member list (it is never even asked for)', async () => {
    const server = fakeServer({ org: null, members: ADMIN_MEMBERS() })
    // R1: ゲストには「メンバー」のタブが無い。そのタブの URL でも「自分」が開く。
    await renderSettings(server)
    await waitFor(() => expect(server.calls.some((c) => c.path === '/api/org')).toBe(true))
    expect(await screen.findByRole('region', { name: '表示' })).toBeTruthy()
    const nav = screen.getByRole('navigation', { name: '設定の区分' })
    expect(within(nav).queryByRole('link', { name: 'メンバー' }) === null).toBe(true)
    expect(within(nav).queryByRole('link', { name: '組織の決まり' }) === null).toBe(true)
    expect(screen.queryByRole('heading', { name: 'メンバー' }) === null).toBe(true)
    expect(screen.queryByRole('heading', { name: '組織' }) === null).toBe(true)
    expect(server.calls.some((c) => c.path.startsWith('/api/org/members'))).toBe(false)
    // 「読めませんでした」の箱も出さない（ゲストには、区切りそのものが無い）。
    expect(screen.queryByText('メンバーの一覧を読めませんでした') === null).toBe(true)
    expect(screen.queryAllByRole('alert').length).toBe(0)
  })

  test('member → admin is sent right away', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const select = await screen.findByRole('combobox', { name: 'みお の役割' })
    await press(() => fireEvent.change(select, { target: { value: 'admin' } }))
    expect(server.calls.find((c) => c.method === 'POST')?.body).toEqual({
      orgId: 'org-1',
      userId: 'mio',
      role: 'admin',
      transferTo: null,
    })
    expect(await screen.findByText('みお を 管理者 にしました')).toBeTruthy()
  })

  test('member → guest with documents: a recipient must be chosen; the move is sent and reported', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const select = await screen.findByRole('combobox', { name: 'みお の役割' })
    await press(() => fireEvent.change(select, { target: { value: 'guest' } }))
    const box = screen.getByRole('dialog', { name: 'みお をゲストにしますか' })
    expect(box.textContent).toContain('3 件の文書とボード')
    expect(box.textContent).toContain('指名で共有されない限り')
    // 移す先の候補は、有効なメンバー（ゲスト・無効な人・本人は出ない）。
    const choices = within(box)
      .getAllByRole('radio')
      .map((r) => (r as HTMLInputElement).value)
    expect(choices).toEqual(['boss', 'me', 'nameless'])
    const confirm = within(box).getByRole('button', { name: 'ゲストにする' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    await press(() => fireEvent.click(confirm))
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false)

    // ボタンを通さずに送っても（Enter など）、移す先が無ければ送らない。
    await press(() => fireEvent.submit(box.querySelector('form') as HTMLFormElement))
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false)

    await press(() => fireEvent.click(within(box).getByRole('radio', { name: /うめ/ })))
    expect(confirm.disabled).toBe(false)
    await press(() => fireEvent.click(confirm))
    expect(server.calls.find((c) => c.method === 'POST')?.body).toEqual({
      orgId: 'org-1',
      userId: 'mio',
      role: 'guest',
      transferTo: 'me',
    })
    expect(await screen.findByText('3 件の文書とボードを うめ に移しました')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true))
  })

  test('remove someone without documents: confirm, then DELETE with no recipient', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const removeGuest = await screen.findByRole('button', { name: 'おきゃく を組織から外す' })
    await press(() => fireEvent.click(removeGuest))
    const box = screen.getByRole('dialog', { name: 'おきゃく を組織から外しますか' })
    expect(within(box).queryByRole('radio') === null).toBe(true)
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '外す' })))
    expect(server.calls.find((c) => c.method === 'DELETE')).toMatchObject({
      path: '/api/org/members/guest',
      body: { orgId: 'org-1', transferTo: null },
    })
    expect(await screen.findByText('おきゃく を組織から外しました')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('row', { name: /おきゃく/ }) === null).toBe(true))
  })

  test('the server refusing (last owner) is shown in the dialog, and nothing is closed', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const removeBoss = await screen.findByRole('button', { name: 'おさ を組織から外す' })
    await press(() => fireEvent.click(removeBoss))
    server.store.failNext = { status: 409, error: 'last_owner' }
    const box = screen.getByRole('dialog')
    await press(() => fireEvent.click(within(box).getByRole('button', { name: '外す' })))
    expect(within(box).getByRole('alert').textContent).toContain('オーナーが1人だけ')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  // 直しの一覧の 44: 外した人の区切りと、戻す道。
  test('an admin sees removed people apart, with what bringing back does not undo, and brings one back', async () => {
    const server = fakeServer({
      members: ADMIN_MEMBERS(),
      removed: [
        {
          userId: 'left',
          name: 'さった',
          avatarUrl: null,
          email: 'left@example.com',
          role: 'member',
          active: true,
          removedAt: '2026-11-20T00:00:00.000Z',
        },
      ],
    })
    await renderSettings(server)
    const removed = await screen.findByRole('region', { name: '外した人' })
    expect(removed.textContent).toContain('持ち主は、元に戻りません')
    const row = within(removed).getByRole('row', { name: /さった/ })
    expect(row.textContent).toContain('left@example.com')
    // 外した人は、メンバーの表には出ない。
    const table = screen.getByRole('group', { name: 'メンバー' })
    expect(within(table).queryByRole('row', { name: /さった/ }) === null).toBe(true)
    await press(() => fireEvent.click(within(row).getByRole('button', { name: 'さった をゲストとして戻す' })))
    expect(server.calls.find((c) => c.method === 'POST')).toMatchObject({
      path: '/api/org/members',
      body: { orgId: 'org-1', userId: 'left', role: 'guest' },
    })
    expect(await screen.findByText('さった を ゲスト として戻しました')).toBeTruthy()
    await waitFor(() =>
      expect(within(screen.getByRole('group', { name: 'メンバー' })).getByRole('row', { name: /さった/ })).toBeTruthy(),
    )
    expect(screen.getByRole('region', { name: '外した人' }).textContent).toContain('外した人はいません')
  })

  // 直しの一覧の 60: 外すと止まるもの（指名の共有の件数と、配置による鍵とエージェントの扱い）。
  for (const single of [false, true]) {
    test(`removing says how many named shares are revoked and that they do not come back (${single ? 'one org per deployment' : 'an org per person'})`, async () => {
      const people = ADMIN_MEMBERS().map((m) => (m.userId === 'guest' ? { ...m, namedShareCount: 2 } : m))
      const server = fakeServer({ members: people, removeRevokesCredentials: single, removed: [] })
      await renderSettings(server)
      const remove = await screen.findByRole('button', { name: 'おきゃく を組織から外す' })
      await press(() => fireEvent.click(remove))
      const box = screen.getByRole('dialog', { name: 'おきゃく を組織から外しますか' })
      expect(box.textContent).toContain('この人への指名の共有 2 件も取り消されます。戻しても、共有は戻りません。')
      expect(box.textContent?.includes('API キーとつないだエージェントも取り消されます')).toBe(single)
      await press(() => fireEvent.click(within(box).getByRole('button', { name: 'やめる' })))
      // 戻す区切り: 前の共有は戻らない。鍵とエージェントは、配置で違う。
      const removed = screen.getByRole('region', { name: '外した人' })
      expect(removed.textContent).toContain('前の共有は戻りません。')
      expect(removed.textContent?.includes('また使えるようになります')).toBe(!single)
      expect(removed.textContent?.includes('取り消したままです')).toBe(single)
    })
  }

  test('no share count when the person has none, and none when only turning someone into a guest', async () => {
    const people = ADMIN_MEMBERS().map((m) => (m.userId === 'mio' ? { ...m, ownedCount: 0, namedShareCount: 4 } : m))
    const server = fakeServer({ members: people })
    await renderSettings(server)
    const remove = await screen.findByRole('button', { name: 'ねむり を組織から外す' })
    await press(() => fireEvent.click(remove))
    expect(dialog().querySelector('[data-slot="revoked-shares"]') === null).toBe(true)
    await press(() => fireEvent.click(within(dialog()).getByRole('button', { name: 'やめる' })))
    const select = await screen.findByRole('combobox', { name: 'みお の役割' })
    await press(() => fireEvent.change(select, { target: { value: 'guest' } }))
    expect(screen.getByRole('dialog', { name: 'みお をゲストにしますか' }).textContent).not.toContain('指名の共有')
  })

  test('removed people are not shown to a plain member', async () => {
    const server = fakeServer({
      org: { ...ORG, role: 'member', canManage: false },
      members: ADMIN_MEMBERS(),
      removed: [
        {
          userId: 'left',
          name: 'さった',
          avatarUrl: null,
          email: null,
          role: 'member',
          active: true,
          removedAt: '2026-11-20T00:00:00.000Z',
        },
      ],
    })
    await renderSettings(server)
    await screen.findByRole('region', { name: 'メンバー' })
    expect(screen.queryByRole('region', { name: '外した人' }) === null).toBe(true)
    expect(document.querySelector('[data-slot="removed-members"]') === null).toBe(true)
    expect(screen.queryByRole('button', { name: /として戻す/ }) === null).toBe(true)
  })

  // 直しの一覧の 47: 管理者がオーナーにかかわる変更をすると、サーバーの断りの理由を出す。
  test('an owner-only change refused for an admin says that only an owner can do it', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const select = await screen.findByRole('combobox', { name: 'みお の役割' })
    server.store.failNext = { status: 403, error: 'owner_required' }
    await press(() => fireEvent.change(select, { target: { value: 'owner' } }))
    expect(await screen.findByText(/オーナーだけができます/)).toBeTruthy()
  })

  test('cancelling the guest change sends nothing and leaves the role as it was', async () => {
    const server = fakeServer({ members: ADMIN_MEMBERS() })
    await renderSettings(server)
    const select = (await screen.findByRole('combobox', { name: 'みお の役割' })) as HTMLSelectElement
    await press(() => fireEvent.change(select, { target: { value: 'guest' } }))
    await press(() => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'やめる' })))
    expect(server.calls.some((c) => c.method !== 'GET')).toBe(false)
    expect(select.value).toBe('member')
  })
})

// ---------------------------------------------------------------------------------------------
// 画面の決まり（4.2）
// ---------------------------------------------------------------------------------------------

describe('screen rules', () => {
  test('every button (icon-only included) has a name; every control is a native, focusable element', async () => {
    await renderSettings(
      fakeServer({ keys: [key({ id: 'k', name: '鍵' })], grants: [grant({ id: 'g' })], members: ADMIN_MEMBERS() }),
    )
    // R1: タブを1つずつ開いて、どのタブでも確かめる。
    const checkTab = () => {
      expect(unnamedButtons()).toEqual([])
      for (const el of Array.from(document.querySelectorAll('button, select, input, a'))) {
        expect((el as HTMLElement).tabIndex).toBeGreaterThanOrEqual(0)
      }
    }
    const nav = screen.getByRole('navigation', { name: '設定の区分' })
    await screen.findByRole('region', { name: '表示' })
    checkTab()
    await press(() => fireEvent.click(within(nav).getByRole('link', { name: 'エージェント' })))
    await screen.findByRole('group', { name: 'つないだエージェント' })
    checkTab()
    await press(() => fireEvent.click(within(nav).getByRole('link', { name: '組織の決まり' })))
    await screen.findByRole('switch', { name: '外部共有' })
    checkTab()
    await press(() => fireEvent.click(within(nav).getByRole('link', { name: '記録' })))
    await screen.findByRole('region', { name: '監査の記録' })
    checkTab()
    await press(() => fireEvent.click(within(nav).getByRole('link', { name: 'メンバー' })))
    await screen.findByRole('region', { name: 'メンバー' })
    checkTab()
    // 絵だけのボタン（外す）は、読み上げの名前と、乗せたときの名前が同じ。
    const remove = screen.getByRole('button', { name: 'みお を組織から外す' })
    expect(remove.getAttribute('title')).toBe('みお を組織から外す')
  })

  test('English has the same screen', async () => {
    setLocale('en')
    await renderSettings(fakeServer({ members: ADMIN_MEMBERS() }), '/settings?tab=rules')
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
    expect(await screen.findByRole('switch', { name: 'External sharing' })).toBeTruthy()
    expect(screen.getByText('These apply to everyone in the organization.')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Sharing' })).toBeTruthy()
    const nav = screen.getByRole('navigation', { name: 'Settings sections' })
    expect(within(nav).getByRole('link', { name: 'Organization rules' }).getAttribute('aria-current')).toBe('page')
    await press(() => fireEvent.click(within(nav).getByRole('link', { name: 'Members' })))
    expect(await screen.findByRole('button', { name: 'Remove みお from the organization' })).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------------------------
// 表示（段2a 波2の小さな直し）
// ---------------------------------------------------------------------------------------------

/** 画面のほかの所（道具の帯など）と同じ置き場を読む、見張りの部品。 */
const probeSeen: boolean[] = []
function PreferencesProbe() {
  probeSeen.push(usePreferences().toolbarLabels)
  return null
}

describe('display — tool names', () => {
  const display = () => screen.findByRole('region', { name: '表示' })
  const labelsSwitch = async () => within(await display()).findByRole('switch', { name: '道具のボタンに名前を出す' })

  test('off by default (pictures only); turning it on saves it for me and the open screens follow', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const sw = await labelsSwitch()
    expect(sw.getAttribute('aria-checked')).toBe('false')
    expect(sw.textContent).toContain('オフ')
    expect(sw.getAttribute('aria-describedby')).toBeTruthy()
    await press(() => fireEvent.click(sw))
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    expect(sw.textContent).toContain('オン')
    expect(server.calls.filter((c) => c.method === 'PATCH')).toEqual([
      { method: 'PATCH', path: '/api/me/preferences', body: { toolbarLabels: true } },
    ])
    expect(await screen.findByText('道具のボタンに名前を出します')).toBeTruthy()
  })

  test('a saved setting is read back; turning it off sends false', async () => {
    const server = fakeServer({ preferences: { toolbarLabels: true } })
    await renderSettings(server)
    const sw = await labelsSwitch()
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    await press(() => fireEvent.click(sw))
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
    expect(server.store.preferences).toEqual({ toolbarLabels: false })
  })

  test('a refused save keeps the old value and says why', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const sw = await labelsSwitch()
    server.store.failNext = { status: 503, error: 'maintenance' }
    // 前のテストの知らせが残ることがあるので、数が増えたことを見る。
    const before = screen.queryAllByText(/できませんでした/).length
    await press(() => fireEvent.click(sw))
    await waitFor(() => expect((sw as HTMLButtonElement).disabled).toBe(false))
    expect(sw.getAttribute('aria-checked')).toBe('false')
    await waitFor(() => expect(screen.queryAllByText(/できませんでした/).length).toBe(before + 1))
  })

  test('the setting is shared with the rest of the screen (the same store the toolbar reads)', async () => {
    const server = fakeServer()
    probeSeen.length = 0
    const { render } = await import('@testing-library/react')
    render(<PreferencesProbe />)
    await renderSettings(server)
    const sw = await labelsSwitch()
    await press(() => fireEvent.click(sw))
    await waitFor(() => expect(probeSeen.at(-1)).toBe(true))
  })
})

// 1文字のキー（T2b-4。D21）: このブラウザーに覚える。サーバーには送らない（`packages/api` の設定の項目に足さない）。
describe('display — single-key shortcuts (T2b-4)', () => {
  const display = () => screen.findByRole('region', { name: '表示' })
  const keysSwitch = async () => within(await display()).findByRole('switch', { name: '1文字のキーを使う' })

  test('on by default; turning it off is kept in this browser, sends nothing, and the keys stop at once', async () => {
    const { isSingleKey, singleKeysOn, setSingleKeys } = await import('@/lib/single-keys')
    setSingleKeys(true)
    const server = fakeServer()
    await renderSettings(server)
    const sw = await keysSwitch()
    expect(sw.getAttribute('aria-checked')).toBe('true')
    expect(sw.getAttribute('aria-describedby')).toBeTruthy()
    const event = () => new KeyboardEvent('keydown', { key: 'd' })
    const onBody = () => {
      const e = event()
      Object.defineProperty(e, 'target', { value: document.body })
      return isSingleKey(e)
    }
    expect(onBody()).toBe(true)
    await press(() => fireEvent.click(sw))
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
    expect(sw.textContent).toContain('オフ')
    expect(singleKeysOn()).toBe(false)
    expect(onBody()).toBe(false)
    expect(server.calls.filter((c) => c.method === 'PATCH')).toEqual([])
    expect(await screen.findByText('1文字のキーを止めました')).toBeTruthy()
    setSingleKeys(true)
  })

  test('the switch is there even when the saved display settings cannot be read', async () => {
    const server = fakeServer()
    server.store.failNext = { status: 503, error: 'maintenance' }
    await renderSettings(server)
    expect(await keysSwitch()).toBeTruthy()
  })
})

// ---------------------------------------------------------------------------------------------
// メールの通知（TM-3。種類ごとに切れる）
// ---------------------------------------------------------------------------------------------

describe('email notifications (TM-3)', () => {
  test('a kind switch sends only that kind (the language is sent at start-up, not here), and shows the new state', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const reply = await screen.findByRole('switch', { name: '自分のコメントに返信が付いた' })
    expect(reply.getAttribute('aria-checked')).toBe('true')
    await press(() => fireEvent.click(reply))
    expect(server.calls.find((c) => c.method === 'PUT')).toEqual({
      method: 'PUT',
      path: '/api/notifications/mail',
      body: { categories: { reply: false } },
    })
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: '自分のコメントに返信が付いた' }).getAttribute('aria-checked')).toBe(
        'false',
      ),
    )
    expect(screen.getByRole('switch', { name: 'メンションされた' }).getAttribute('aria-checked')).toBe('true')
  })

  test('turning all email off disables the kind switches (shown as off), and back on restores them', async () => {
    const server = fakeServer()
    await renderSettings(server)
    const all = await screen.findByRole('switch', { name: 'メールで受け取る' })
    await press(() => fireEvent.click(all))
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'メールで受け取る' }).getAttribute('aria-checked')).toBe('false'),
    )
    const mention = screen.getByRole('switch', { name: 'メンションされた' }) as HTMLButtonElement
    expect(mention.disabled).toBe(true)
    expect(mention.getAttribute('aria-checked')).toBe('false')
    await press(() => fireEvent.click(screen.getByRole('switch', { name: 'メールで受け取る' })))
    await waitFor(() =>
      expect((screen.getByRole('switch', { name: 'メンションされた' }) as HTMLButtonElement).disabled).toBe(false),
    )
  })

  test('a deployment without email says so and shows no switches', async () => {
    const server = fakeServer()
    server.store.mail.mail = 'none'
    await renderSettings(server)
    expect(
      await screen.findByText('この配置では、メールを送りません。お知らせは、アプリの中だけに出ます。'),
    ).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'メールで受け取る' }) === null).toBe(true)
  })
})
