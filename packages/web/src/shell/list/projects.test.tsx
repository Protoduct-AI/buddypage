// プロジェクトの画面（SPEC_projects 4.2〜4.5、T4a）: 左のメニューの「プロジェクト」、プロジェクトのホームの頭、中のフォルダの行と
// 道しるべ、移すダイアログの段、作れない組織の案内（作る窓、消す確かめ、1回だけの知らせ）、一覧に無い置き場。
import { beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { type OrgAllowance, orgKindRules } from '@app/shared'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { toast } from 'sonner'
import { setLocale } from '@/i18n'
import { resetMyNameForTest } from '@/lib/my-name'
import type { Folder } from './api'
import { RENAME_NOTICE_KEY, STAR_RENAME_NOTICE_KEY } from '@/shell/nav/rename-notice'
import { artifact, fakeServer, ME, press, renderShell, unnamedButtons } from './testing'

/** 切り替えが `on` のサーバー（SPEC_projects v10 の 6章）。このファイルの T4a の画面は、全部これで見る。 */
const onServer = (start: Parameters<typeof fakeServer>[0] = {}) => fakeServer({ projectsMode: 'on', ...start })

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const nav = () => screen.getAllByRole('navigation', { name: 'メニュー' })[0]

const ORGS = {
  orgs: [{ id: 'org', name: '自分', kind: 'personal' as const, role: 'owner' as const }],
  currentOrgId: 'org',
}

/** 上限の答え。`topFolders` だけを替える。 */
function limits(topFolders: { used: number; max: number | null }): OrgAllowance {
  return {
    orgId: 'org',
    source: 'plan',
    plan: 'free',
    items: {
      artifacts: { used: 1, max: null, remaining: null },
      attachmentBytes: { used: 0, max: null, remaining: null },
      publicLinks: { used: 0, max: null, remaining: null },
      members: { used: 1, max: null, remaining: null },
      topFolders: {
        ...topFolders,
        remaining: topFolders.max === null ? null : Math.max(0, topFolders.max - topFolders.used),
      },
    },
    fileMaxBytes: 25 * 1024 * 1024,
    kinds: orgKindRules({ create: true, publicLink: true }),
    problems: [],
  } as OrgAllowance
}

const PROJECT: Folder = {
  id: 'p1',
  orgId: 'org',
  name: '案件A',
  parentId: null,
  project: {
    state: 'off',
    role: null,
    description: '見積もりと報告をまとめる',
    memberCount: 0,
    hasGuests: false,
    needsManager: false,
  },
}
const INNER: Folder = { id: 'c1', orgId: 'org', name: '設計', parentId: 'p1' }
const DEEPER: Folder = { id: 'c2', orgId: 'org', name: '図面', parentId: 'c1' }

async function openMenu(trigger: HTMLElement) {
  await press(() => fireEvent.keyDown(trigger, { key: 'Enter' }))
  return screen.findByRole('menu')
}

describe('切り替え（projectsMode、SPEC_projects v10 の 6章と成功条件 28）', () => {
  // 欄が無い・on 以外の値・読めない、は全部 off。off は T4a の前の main と同じ見た目。
  const offCases: { label: string; server: () => ReturnType<typeof fakeServer> }[] = [
    { label: '欄が無い', server: () => fakeServer({ folders: [PROJECT, INNER] }) },
    { label: "'off'", server: () => fakeServer({ folders: [PROJECT, INNER], projectsMode: 'off' }) },
    { label: "知らない値 'yes'", server: () => fakeServer({ folders: [PROJECT, INNER], projectsMode: 'yes' }) },
    { label: "大文字 'ON'", server: () => fakeServer({ folders: [PROJECT, INNER], projectsMode: 'ON' }) },
  ]
  for (const { label, server } of offCases) {
    test(`${label}: 左は「フォルダ」「フォルダを作る」で、全部のフォルダを平らに並べる。「プロジェクト」は出ない`, async () => {
      await renderShell(server(), '/?folder=c1')
      const menu = nav()
      expect(await within(menu).findByRole('link', { name: '設計' })).toBeTruthy()
      expect(within(menu).getByRole('link', { name: '設計' }).getAttribute('aria-current')).toBe('page')
      expect(within(menu).getByRole('link', { name: '案件A' })).toBeTruthy()
      expect(within(menu).getByRole('heading', { level: 2, name: 'フォルダ' })).toBeTruthy()
      expect(within(menu).getByRole('button', { name: 'フォルダを作る' })).toBeTruthy()
      expect(within(menu).queryByTestId('nav-projects-heading')).toBeNull()
      expect(document.body.textContent).not.toContain('プロジェクト')
    })
  }

  test('初めの読み込みが失敗したら off（「フォルダ」。v12）', async () => {
    const server = onServer({ folders: [PROJECT] })
    server.store.failFolders = 500
    await renderShell(server)
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/folders'))).toBe(true))
    await press(() => {})
    expect(within(nav()).getByRole('heading', { level: 2, name: 'フォルダ' })).toBeTruthy()
    expect(within(nav()).getByText('フォルダはまだありません')).toBeTruthy()
    expect(within(nav()).queryByTestId('nav-projects-heading')).toBeNull()
  })

  /**
   * カードのメニューでスターを付ける・外す（成功すると、左のメニューを読み直す）。読み直しの `GET /api/folders` を待つ。
   * 出た知らせは消してから戻る（知らせは、テストのファイルをまたいで残り、ほかのテストの文の探しと重なるため）。
   */
  async function starToReload(server: ReturnType<typeof fakeServer>, title: string, action: string) {
    const reads = () => server.calls.filter((call) => call.method === 'GET' && call.path.startsWith('/api/folders'))
    const before = reads().length
    const menu = await openMenu(screen.getAllByRole('button', { name: `${title} のメニュー` })[0])
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: action })))
    await waitFor(() => expect(reads().length).toBeGreaterThan(before))
    await press(() => {})
    await press(() => toast.dismiss())
    await waitFor(() => expect(screen.queryByText(/^スターを(付け|外し)ました$/)).toBeNull())
  }

  test('v12: on と読めた後に読み直しが失敗しても「プロジェクト」のまま（off に戻さない）', async () => {
    const server = onServer({ folders: [PROJECT], items: [artifact({ id: 'a', title: '星にするもの' })] })
    await renderShell(server)
    expect(await within(nav()).findByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
    await screen.findByRole('link', { name: '星にするもの' })
    server.store.failFolders = 500
    await starToReload(server, '星にするもの', 'スターを付ける')
    expect(within(nav()).getByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
    expect(within(nav()).queryByRole('heading', { level: 2, name: 'フォルダ' })).toBeNull()
  })

  test('v12: on の後に off と読めたら、すぐ「フォルダ」。その後に on と読めたら、すぐ「プロジェクト」', async () => {
    const server = onServer({ folders: [PROJECT], items: [artifact({ id: 'a', title: '星にするもの' })] })
    await renderShell(server)
    expect(await within(nav()).findByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
    await screen.findByRole('link', { name: '星にするもの' })
    server.store.projectsMode = 'off'
    await starToReload(server, '星にするもの', 'スターを付ける')
    expect(within(nav()).getByRole('heading', { level: 2, name: 'フォルダ' })).toBeTruthy()
    expect(within(nav()).queryByTestId('nav-projects-heading')).toBeNull()
    server.store.projectsMode = 'on'
    await starToReload(server, '星にするもの', 'スターを外す')
    expect(within(nav()).getByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
  })

  test('v12: 組織を切り替えた直後も、新しい組織の答えを読むまで、前の値（on）のまま', async () => {
    const server = onServer({
      orgs: {
        orgs: [
          { id: 'org', name: '自分', kind: 'personal', role: 'owner' },
          { id: 'T', name: '営業チーム', kind: 'team', role: 'member' },
        ],
        currentOrgId: 'org',
        teams: true,
      },
      folders: [PROJECT, { id: 'ft', orgId: 'T', name: 'チームの案件', parentId: null }],
    })
    await renderShell(server)
    expect(await within(nav()).findByRole('link', { name: '案件A' })).toBeTruthy()
    let release = () => {}
    server.store.holdFolders = new Promise<void>((resolve) => {
      release = resolve
    })
    await press(() =>
      fireEvent.keyDown(within(nav()).getByRole('button', { name: /組織を切り替える/ }), { key: 'Enter' }),
    )
    await press(() => fireEvent.click(screen.getByRole('menuitemradio', { name: /営業チーム/ })))
    await within(nav()).findByRole('button', { name: '組織を切り替える（今は 営業チーム）' })
    // 前の組織の行は出さない（読み終えていない）が、切り替えの値は on のまま。
    expect(within(nav()).queryByRole('link', { name: '案件A' })).toBeNull()
    expect(within(nav()).getByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
    expect(within(nav()).queryByRole('heading', { level: 2, name: 'フォルダ' })).toBeNull()
    server.store.holdFolders = null
    release()
    expect(await within(nav()).findByRole('link', { name: 'チームの案件' })).toBeTruthy()
    expect(within(nav()).getByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
  })

  test("'on' のときだけ、左は「プロジェクト」「プロジェクトを作る」", async () => {
    await renderShell(onServer())
    expect(await within(nav()).findByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
    expect(within(nav()).getByText('プロジェクトはまだありません')).toBeTruthy()
    expect(within(nav()).getByRole('button', { name: 'プロジェクトを作る' })).toBeTruthy()
    expect(within(nav()).queryByRole('heading', { level: 2, name: 'フォルダ' })).toBeNull()
  })

  test('off: 知らせは T1 のスターの分だけ。作る窓は上限（topFolders 0）を見ずに今の窓で、親を送らない', async () => {
    const server = fakeServer({ items: [artifact({ title: '星', starred: true })], orgs: ORGS })
    server.store.limits = limits({ used: 1, max: 0 })
    const { router } = await renderShell(server)
    const notice = await within(nav()).findByTestId('star-rename-notice')
    expect(notice.textContent).toContain('ピン留めは「スター」に名前が変わりました。')
    expect(within(nav()).queryByTestId('rename-notice')).toBeNull()
    expect(within(nav()).queryByTestId('create-closed-notice')).toBeNull()
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    await press(() => fireEvent.click(within(nav()).getByRole('button', { name: 'フォルダを作る' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダを作る' })
    expect(within(dialog).queryByTestId('cannot-create')).toBeNull()
    const input = within(dialog).getByRole('textbox', { name: 'フォルダの名前' })
    await press(() => fireEvent.change(input, { target: { value: '下書き置き場' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    await waitFor(() => expect(router.state.location.search).toBe('?folder=f1'))
    const post = server.calls.find((call) => call.method === 'POST' && call.path === '/api/folders')
    expect(post?.body).toEqual({ name: '下書き置き場', orgId: 'org' })
  })

  test('off: フォルダの画面は名前と中身だけ（道しるべ、中のフォルダ、説明と共有の行、「⋯」は無い）', async () => {
    await renderShell(
      fakeServer({ folders: [PROJECT, INNER], items: [artifact({ title: '中の文書', folderId: 'p1' })] }),
      '/?folder=p1',
    )
    expect(await screen.findByRole('heading', { level: 1, name: '案件A' })).toBeTruthy()
    expect(await screen.findByRole('link', { name: '中の文書' })).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: '今いる場所' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'フォルダ' })).toBeNull()
    expect(screen.queryByRole('button', { name: '「案件A」のメニュー' })).toBeNull()
    expect(screen.queryByText('見積もりと報告をまとめる')).toBeNull()
  })

  test('off: カードに名札を添えず、リスト表示の置き場は、そのフォルダの名前だけ。一覧に無い置き場は「フォルダなし」', async () => {
    await renderShell(
      fakeServer({
        items: [
          artifact({ title: '中の中の文書', folderId: 'c1' }),
          artifact({ title: '隠れた所の文書', folderId: 'hidden' }),
        ],
        folders: [PROJECT, INNER],
      }),
    )
    await screen.findByRole('link', { name: '中の中の文書' })
    expect(screen.queryByTestId('project-tag')).toBeNull()
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
    const table = await screen.findByRole('table')
    expect(within(table).getByRole('columnheader', { name: 'フォルダ' })).toBeTruthy()
    const row = (title: string) =>
      within(table)
        .getByRole('rowheader', { name: new RegExp(title) })
        .closest('tr') as HTMLElement
    expect(within(row('中の中の文書')).getByText('設計')).toBeTruthy()
    expect(row('中の中の文書').textContent).not.toContain('案件A')
    expect(within(row('隠れた所の文書')).getByText('フォルダなし')).toBeTruthy()
    expect(document.body.textContent).not.toContain('hidden')
  })

  test('off: 移すダイアログは今の平らな並びと文言。今の置き場が一覧に無ければ、何も選ばず、選ぶまで押せない', async () => {
    const server = fakeServer({
      items: [artifact({ id: 'h', title: '外されたもの', folderId: 'hidden', metaRev: 3 })],
      folders: [PROJECT, INNER, DEEPER],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '外されたもの' })
    const menu = await openMenu(screen.getAllByRole('button', { name: '外されたもの のメニュー' })[0])
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'フォルダへ移す' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダへ移す' })
    expect(dialog.textContent).not.toContain('今の置き場は、ここには出ません。')
    const radios = within(dialog).getAllByRole('radio') as HTMLInputElement[]
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual([
      'フォルダなし',
      '案件A',
      '設計',
      '図面',
    ])
    expect(radios.some((radio) => radio.checked)).toBe(false)
    const submit = within(dialog).getByRole('button', { name: '移す' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: '設計' })))
    await press(() => fireEvent.click(submit))
    expect(await screen.findByText('「設計」へ移しました')).toBeTruthy()
    expect(server.calls.find((call) => call.method === 'PATCH')?.body).toEqual({ metaRev: 3, folderId: 'c1' })
  })

  for (const mode of ['off', 'on'] as const) {
    test(`${mode}: フォルダの道で、フォルダの一覧が読めなかったら、題は「一覧」（読み込み中のまま止めない。main と同じ）`, async () => {
      const server = fakeServer({ folders: [PROJECT], projectsMode: mode })
      server.store.failFolders = 500
      await renderShell(server, '/?folder=p1')
      expect(await screen.findByRole('heading', { level: 1, name: '一覧' })).toBeTruthy()
      expect(screen.queryByRole('heading', { level: 1, name: '読み込み中…' })).toBeNull()
      expect(screen.queryByRole('heading', { name: 'ページが見つかりません' })).toBeNull()
    })
  }

  test('名前を聞く欄は、見つかったフォルダの中では出さず、フォルダが見つからない（一覧が読めない）ときは出す（main と同じ）', async () => {
    const ask = { name: 'お名前を教えてください' }
    const unnamed = { ...ME, name: null, nameEditable: true }
    resetMyNameForTest()
    const found = fakeServer({ folders: [PROJECT] })
    found.store.me = unnamed
    const first = await renderShell(found, '/?folder=p1')
    expect(await screen.findByRole('heading', { level: 1, name: '案件A' })).toBeTruthy()
    await waitFor(() => expect(found.calls.some((call) => call.path === '/api/me')).toBe(true))
    await press(() => {})
    expect(screen.queryByRole('heading', ask)).toBeNull()
    first.view.unmount()

    resetMyNameForTest()
    const failed = fakeServer({ folders: [PROJECT] })
    failed.store.me = unnamed
    failed.store.failFolders = 500
    await renderShell(failed, '/?folder=p1')
    await screen.findByRole('heading', { level: 1, name: '一覧' })
    expect(await screen.findByRole('heading', ask)).toBeTruthy()
  })

  test('off: 一覧に無いフォルダの道は、読み終えてから無いページ（名前は出さない）', async () => {
    await renderShell(
      fakeServer({ items: [artifact({ title: '隠れた所の文書', folderId: 'hidden' })] }),
      '/?folder=hidden',
    )
    expect(await screen.findByRole('heading', { level: 1, name: 'ページが見つかりません' })).toBeTruthy()
    expect(screen.queryByText('隠れた所の文書')).toBeNull()
  })
})

describe('名前が替わった知らせ（on、SPEC_projects 4.4）', () => {
  const starredServer = () => onServer({ items: [artifact({ title: '星の文書', starred: true })] })

  test('1回出て、閉じると焦点はプロジェクトの見出しへ移り、このブラウザーに覚えて二度と出ない', async () => {
    const first = await renderShell(starredServer())
    const notice = await within(nav()).findByTestId('rename-notice')
    expect(notice.textContent).toContain('ピン留めは「スター」に、フォルダは「プロジェクト」に名前が変わりました。')
    expect(within(nav()).queryByTestId('star-rename-notice')).toBeNull()
    await press(() => fireEvent.click(within(notice).getByRole('button', { name: '知らせを閉じる' })))
    expect(within(nav()).queryByTestId('rename-notice')).toBeNull()
    expect(document.activeElement).toBe(within(nav()).getByTestId('nav-projects-heading'))
    first.view.unmount()

    await renderShell(starredServer())
    expect(await within(nav()).findByText('星の文書')).toBeTruthy()
    expect(within(nav()).queryByTestId('rename-notice')).toBeNull()
  })

  test('T1 の「ピン留めは『スター』に」を閉じた人には、プロジェクトの分だけを出す', async () => {
    localStorage.setItem(STAR_RENAME_NOTICE_KEY, '1')
    await renderShell(starredServer())
    const notice = await within(nav()).findByTestId('rename-notice')
    expect(notice.textContent).toContain('フォルダは「プロジェクト」に名前が変わりました。')
    expect(notice.textContent).not.toContain('ピン留め')
    await press(() => fireEvent.click(within(notice).getByRole('button', { name: '知らせを閉じる' })))
    expect(localStorage.getItem(RENAME_NOTICE_KEY)).toBe('1')
  })

  test('localStorage が使えなくても閉じられ、焦点は見出しへ移る', async () => {
    const setItem = spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    try {
      await renderShell(starredServer())
      const notice = await within(nav()).findByTestId('rename-notice')
      await press(() => fireEvent.click(within(notice).getByRole('button', { name: '知らせを閉じる' })))
      expect(within(nav()).queryByTestId('rename-notice')).toBeNull()
      expect(document.activeElement).toBe(within(nav()).getByTestId('nav-projects-heading'))
    } finally {
      setItem.mockRestore()
    }
  })
})

describe('左のメニューの「プロジェクト」', () => {
  test('いちばん上のフォルダだけを並べ、中のフォルダに居るときは、そのプロジェクトに今いる所の印（location）', async () => {
    await renderShell(onServer({ folders: [PROJECT, INNER, DEEPER] }), '/?folder=c2')
    const menu = nav()
    const link = await within(menu).findByRole('link', { name: '案件A' })
    expect(within(menu).queryByRole('link', { name: '設計' })).toBeNull()
    expect(within(menu).queryByRole('link', { name: '図面' })).toBeNull()
    expect(link.getAttribute('aria-current')).toBe('location')
    expect(within(menu).getByRole('heading', { level: 2, name: 'プロジェクト' })).toBeTruthy()
    expect(unnamedButtons(menu)).toEqual([])
  })

  test('作れない組織（上限 0）: 1回だけの知らせを、名前替えの知らせと別に出す。押すと作れないことと案内を出し、何も送らない', async () => {
    const server = onServer({ folders: [PROJECT], orgs: ORGS })
    server.store.limits = limits({ used: 1, max: 0 })
    const first = await renderShell(server)
    const closed = await within(nav()).findByTestId('create-closed-notice')
    expect(closed.textContent).toContain('今あるプロジェクトは、そのまま使えます。この組織では、新しく作れません。')
    // 名前替えの知らせを閉じても、作れなくなった知らせは残る（鍵が別）。
    const renamed = within(nav()).getByTestId('rename-notice')
    await press(() => fireEvent.click(within(renamed).getByRole('button', { name: '知らせを閉じる' })))
    expect(within(nav()).getByTestId('create-closed-notice')).toBeTruthy()
    await press(() => fireEvent.click(within(closed).getByRole('button', { name: '知らせを閉じる' })))
    expect(within(nav()).queryByTestId('create-closed-notice')).toBeNull()
    expect(document.activeElement).toBe(within(nav()).getByTestId('nav-projects-heading'))
    first.view.unmount()

    // 次からは出ない。「プロジェクトを作る」は隠さず、押すと作れないことを出す。
    await renderShell(server)
    await within(nav()).findByRole('link', { name: '案件A' })
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    expect(within(nav()).queryByTestId('create-closed-notice')).toBeNull()
    const create = within(nav()).getByRole('button', { name: 'プロジェクトを作る' })
    create.focus()
    await press(() => fireEvent.click(create))
    const dialog = await screen.findByRole('dialog', { name: 'プロジェクトを作る' })
    expect(within(dialog).getByTestId('cannot-create').textContent).toContain(
      'この組織では、プロジェクトを作れません。今あるプロジェクトは、そのまま使えます。',
    )
    expect(within(dialog).queryByRole('textbox')).toBeNull()
    expect(within(dialog).getByRole('link', { name: '使用量を見る' }).getAttribute('href')).toBe('/settings#usage')
    // 閉じるボタンは右上の × の1つだけ（同じ名前を2つ並べない）。
    const closes = within(dialog).getAllByRole('button', { name: '閉じる' })
    expect(closes).toHaveLength(1)
    expect(closes[0].getAttribute('data-slot')).toBe('dialog-close')
    await press(() => fireEvent.click(closes[0]))
    expect(screen.queryByRole('dialog', { name: 'プロジェクトを作る' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(create))
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/folders')).toBe(false)
  })

  test('作れる組織、上限の無い組織では、作れなくなった知らせを出さない', async () => {
    const server = onServer({ folders: [PROJECT], orgs: ORGS })
    server.store.limits = limits({ used: 1, max: null })
    await renderShell(server)
    await within(nav()).findByRole('link', { name: '案件A' })
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    expect(within(nav()).queryByTestId('create-closed-notice')).toBeNull()
    expect(within(nav()).getByTestId('rename-notice')).toBeTruthy()
  })
})

describe('プロジェクトのホームと中のフォルダ', () => {
  test('頭: 名前、説明、共有の状態を言葉で。中のフォルダの行を押すと、道しるべつきでそのフォルダが開き、道しるべで戻れる', async () => {
    const server = onServer({
      items: [artifact({ title: '見積もり', folderId: 'p1' }), artifact({ title: '設計の下書き', folderId: 'c1' })],
      folders: [PROJECT, INNER],
    })
    const { router } = await renderShell(server, '/?folder=p1')
    expect(await screen.findByRole('heading', { level: 1, name: '案件A' })).toBeTruthy()
    expect(screen.getByText('見積もりと報告をまとめる')).toBeTruthy()
    expect(screen.getByTestId('project-state').textContent).toBe('自分の整理用')
    // プロジェクトのホームには道しるべを出さない。
    expect(screen.queryByRole('navigation', { name: '今いる場所' })).toBeNull()
    const inside = screen.getByRole('region', { name: 'フォルダ' })
    const row = within(inside).getByRole('link', { name: '設計' })
    expect(row.getAttribute('href')).toBe('/?folder=c1')

    await press(() => fireEvent.click(row))
    expect(router.state.location.search).toBe('?folder=c1')
    expect(await screen.findByRole('heading', { level: 1, name: '設計' })).toBeTruthy()
    const crumbs = screen.getByRole('navigation', { name: '今いる場所' })
    const back = within(crumbs).getByRole('link', { name: '案件A' })
    expect(within(crumbs).getByText('設計').getAttribute('aria-current')).toBe('page')
    expect(await screen.findByRole('link', { name: '設計の下書き' })).toBeTruthy()
    expect(screen.getByText('中のフォルダはありません。')).toBeTruthy()
    // 中のフォルダには、プロジェクトの頭（説明・状態・消す）を出さない。
    expect(screen.queryByTestId('project-state')).toBeNull()
    expect(screen.queryByRole('button', { name: '「案件A」のメニュー' })).toBeNull()

    await press(() => fireEvent.click(back))
    expect(router.state.location.search).toBe('?folder=p1')
    expect(await screen.findByRole('heading', { level: 1, name: '案件A' })).toBeTruthy()
  })

  test('空のプロジェクトは「ここで作るか、一覧から移せます」と言う。中のフォルダを作ると、親を送る', async () => {
    const server = onServer({ folders: [PROJECT] })
    const { router } = await renderShell(server, '/?folder=p1')
    expect(await screen.findByText('まだ何もありません。ここで作るか、一覧から移せます。')).toBeTruthy()
    const inside = screen.getByRole('region', { name: 'フォルダ' })
    await press(() => fireEvent.click(within(inside).getByRole('button', { name: 'フォルダを作る' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダを作る' })
    const input = within(dialog).getByRole('textbox', { name: 'フォルダの名前' })
    await press(() => fireEvent.change(input, { target: { value: '見積もりの控え' } }))
    await press(() => fireEvent.submit(input.closest('form') as HTMLFormElement))
    await waitFor(() => expect(router.state.location.search).toBe('?folder=f2'))
    const post = server.calls.find((call) => call.method === 'POST' && call.path === '/api/folders')
    expect(post?.body).toEqual({ name: '見積もりの控え', parentId: 'p1' })
    expect(await screen.findByRole('navigation', { name: '今いる場所' })).toBeTruthy()
  })

  test('作れない組織では、中のフォルダも作れないと出す（何も送らない）', async () => {
    const server = onServer({ folders: [PROJECT], orgs: ORGS })
    server.store.limits = limits({ used: 1, max: 0 })
    await renderShell(server, '/?folder=p1')
    await screen.findByRole('heading', { level: 1, name: '案件A' })
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    const inside = screen.getByRole('region', { name: 'フォルダ' })
    await press(() => fireEvent.click(within(inside).getByRole('button', { name: 'フォルダを作る' })))
    const dialog = await screen.findByRole('dialog', { name: 'フォルダを作る' })
    expect(within(dialog).getByTestId('cannot-create').textContent).toContain('この組織では、フォルダを作れません。')
    expect(within(dialog).queryByRole('textbox')).toBeNull()
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/folders')).toBe(false)
  })

  test('無い・見えないフォルダの道は、無いページと同じ画面（あるかどうかを言わない）', async () => {
    await renderShell(
      onServer({ items: [artifact({ title: '隠れた所の文書', folderId: 'hidden' })] }),
      '/?folder=hidden',
    )
    expect(await screen.findByRole('heading', { level: 1, name: 'ページが見つかりません' })).toBeTruthy()
    expect(screen.queryByText('隠れた所の文書')).toBeNull()
    expect(screen.getByRole('link', { name: '一覧に戻る' }).getAttribute('href')).toBe('/')
  })
})

describe('プロジェクトを消す', () => {
  test('作れない組織では、作り直せないことを1行足す。Esc で閉じると何も送らず、焦点は「⋯」へ戻る', async () => {
    const server = onServer({ folders: [PROJECT], orgs: ORGS })
    server.store.limits = limits({ used: 1, max: 0 })
    await renderShell(server, '/?folder=p1')
    await screen.findByRole('heading', { level: 1, name: '案件A' })
    await waitFor(() => expect(server.calls.some((call) => call.path.startsWith('/api/org/limits'))).toBe(true))
    await press(() => {})
    const trigger = screen.getByRole('button', { name: '「案件A」のメニュー' })
    const menu = await openMenu(trigger)
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'プロジェクトを消す' })))
    const dialog = await screen.findByRole('alertdialog', { name: '「案件A」を消しますか？' })
    expect(dialog.textContent).toContain('中の項目は消えずに、組織の直下へ戻ります。')
    expect(within(dialog).getByTestId('no-recreate').textContent).toBe(
      'この組織では、新しいプロジェクトを作れません。消すと、作り直せません。',
    )
    await press(() => fireEvent.keyDown(dialog, { key: 'Escape' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(server.calls.some((call) => call.method === 'DELETE')).toBe(false)
  })

  test('消すと、送って一覧へ戻り、メニューから消える。作れる組織では、作り直せない行を出さない', async () => {
    const server = onServer({ folders: [PROJECT], items: [artifact({ title: '中の文書', folderId: 'p1' })] })
    const { router } = await renderShell(server, '/?folder=p1')
    const trigger = await screen.findByRole('button', { name: '「案件A」のメニュー' })
    const menu = await openMenu(trigger)
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'プロジェクトを消す' })))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).queryByTestId('no-recreate')).toBeNull()
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '消す' })))
    expect(await screen.findByText('プロジェクト「案件A」を消しました')).toBeTruthy()
    await waitFor(() => expect(router.state.location.search).toBe(''))
    const call = server.calls.find((c) => c.method === 'DELETE')
    expect(call?.path).toBe('/api/folders/p1')
    expect(call?.idempotencyKey).toBeTruthy()
    await waitFor(() => expect(within(nav()).queryByRole('link', { name: '案件A' })).toBeNull())
  })

  test('中にフォルダがあって断られたら、理由を出し、プロジェクトは残る', async () => {
    const server = onServer({ folders: [PROJECT, INNER] })
    const { router } = await renderShell(server, '/?folder=p1')
    const trigger = await screen.findByRole('button', { name: '「案件A」のメニュー' })
    const menu = await openMenu(trigger)
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: 'プロジェクトを消す' })))
    const dialog = await screen.findByRole('alertdialog')
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '消す' })))
    expect(
      await screen.findByText('プロジェクトを消せませんでした。中にフォルダがあるあいだは、消せません。'),
    ).toBeTruthy()
    expect(router.state.location.search).toBe('?folder=p1')
    expect(within(nav()).getByRole('link', { name: '案件A' })).toBeTruthy()
  })
})

describe('置き場の名札と、移すダイアログの段', () => {
  test('一覧のカードには、入っているプロジェクトの名札を添える。一覧に無い置き場には何も添えない', async () => {
    await renderShell(
      onServer({
        items: [
          artifact({ title: '中の中の文書', folderId: 'c1' }),
          artifact({ title: '隠れた所の文書', folderId: 'hidden' }),
          artifact({ title: '直下の文書' }),
        ],
        folders: [PROJECT, INNER],
      }),
    )
    const inner = await screen.findByRole('link', { name: '中の中の文書' })
    const card = inner.closest('li') as HTMLElement
    expect(within(card).getByTestId('project-tag').textContent).toContain('案件A')
    expect(within(card).getByText('プロジェクト「案件A」')).toBeTruthy()
    for (const title of ['隠れた所の文書', '直下の文書']) {
      const other = screen.getByRole('link', { name: title }).closest('li') as HTMLElement
      expect(within(other).queryByTestId('project-tag')).toBeNull()
    }
    expect(document.querySelector('a[href*="folder=hidden"]')).toBeNull()
  })

  test('リスト表示の置き場は「プロジェクト › フォルダ」。一覧に無い置き場は、置き場の無い項目と同じ「なし」', async () => {
    await renderShell(
      onServer({
        items: [
          artifact({ title: '中の中の文書', folderId: 'c1' }),
          artifact({ title: '隠れた所の文書', folderId: 'hidden' }),
        ],
        folders: [PROJECT, INNER],
      }),
    )
    await screen.findByRole('link', { name: '中の中の文書' })
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'リスト表示' })))
    const table = await screen.findByRole('table')
    const row = (title: string) =>
      within(table)
        .getByRole('rowheader', { name: new RegExp(title) })
        .closest('tr')
    expect(within(row('中の中の文書') as HTMLElement).getByText('案件A › 設計')).toBeTruthy()
    expect(within(row('隠れた所の文書') as HTMLElement).getByText('なし')).toBeTruthy()
  })

  test('行き先は、組織の直下、プロジェクト、その中のフォルダの段。中のフォルダは、どこの中かを読み上げる', async () => {
    const server = onServer({
      items: [artifact({ id: 'm', title: '移すもの', metaRev: 2 })],
      folders: [PROJECT, INNER, DEEPER],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '移すもの' })
    const menu = await openMenu(screen.getAllByRole('button', { name: '移すもの のメニュー' })[0])
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '移す' })))
    const dialog = await screen.findByRole('dialog', { name: '移す' })
    const radios = within(dialog).getAllByRole('radio')
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual([
      '組織の直下',
      '案件A',
      '設計 「案件A」の中',
      '図面 「設計」の中',
    ])
    // 今の置き場（直下）が選んである。
    expect((within(dialog).getByRole('radio', { name: '組織の直下' }) as HTMLInputElement).checked).toBe(true)
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: '図面 「設計」の中' })))
    await press(() => fireEvent.click(within(dialog).getByRole('button', { name: '移す' })))
    expect(await screen.findByText('「図面」へ移しました')).toBeTruthy()
    const patch = server.calls.find((call) => call.method === 'PATCH')
    expect(patch?.body).toEqual({ metaRev: 2, folderId: 'c2' })
  })

  test('今の置き場が一覧に無くても開けて、何も選ばれていない（選ぶまで押せない）。直下へ出せる', async () => {
    const server = onServer({
      items: [artifact({ id: 'h', title: '外されたもの', folderId: 'hidden', metaRev: 7 })],
      folders: [PROJECT],
    })
    await renderShell(server)
    await screen.findByRole('link', { name: '外されたもの' })
    const menu = await openMenu(screen.getAllByRole('button', { name: '外されたもの のメニュー' })[0])
    await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '移す' })))
    const dialog = await screen.findByRole('dialog', { name: '移す' })
    expect(dialog.textContent).toContain('今の置き場は、ここには出ません。')
    expect(
      within(dialog)
        .getAllByRole('radio')
        .some((radio) => (radio as HTMLInputElement).checked),
    ).toBe(false)
    const submit = within(dialog).getByRole('button', { name: '移す' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await press(() => fireEvent.click(within(dialog).getByRole('radio', { name: '組織の直下' })))
    expect(submit.disabled).toBe(false)
    await press(() => fireEvent.click(submit))
    await waitFor(() => expect(server.calls.some((call) => call.method === 'PATCH')).toBe(true))
    expect(server.calls.find((call) => call.method === 'PATCH')?.body).toEqual({ metaRev: 7, folderId: null })
  })
})
