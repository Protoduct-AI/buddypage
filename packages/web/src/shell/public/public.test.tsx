import { beforeEach, describe, expect, test } from 'bun:test'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { APP_LOCALES, setLocale } from '@/i18n'
import { setContentOriginForTest } from '@/doc/diagram/render'
import { frameServer, press, renderFrame, unnamedButtons } from '@/shell/topbar/testing'
import { ARTIFACT_KINDS } from '@app/shared'
import type { PublicView } from './index'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})

const VIEW = (fields: Partial<PublicView> = {}): PublicView => ({
  title: '見積もりの下書き',
  kind: 'doc',
  content: { type: 'text', text: '1行目\n2行目' },
  savedAt: '2026-11-24T07:40:00.000Z',
  expiresAt: null,
  notice: 'unverified_user_content',
  ...fields,
})

describe('読むだけの表示（公開リンク。C7）', () => {
  test('題と中身を、同じ道を Accept: application/json で読んで出す。先頭に「利用者が作った未検証の内容」', async () => {
    const server = frameServer({ publicView: VIEW({ expiresAt: '2026-12-31T00:00:00.000Z' }) })
    await renderFrame(server, '/s/abc_DEF-123')
    expect(await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
    const call = server.calls.find((c) => c.path.startsWith('/s/'))
    expect(call?.path).toBe('/s/abc_DEF-123')
    expect(call?.accept).toBe('application/json')
    expect(screen.getByRole('note').textContent).toBe('利用者が作った未検証の内容です。運営は中身を確かめていません。')
    expect(screen.getByText('閲覧のみ')).toBeTruthy()
    expect(screen.getByText(/このリンクは .+ まで/)).toBeTruthy()
    expect(document.querySelector('[data-slot="public-body"]')?.textContent).toBe('1行目\n2行目')
    // 公開リンクの人には、コメント・版の履歴・共有・部屋の入口を出さない。
    // （知らせの欄は、前のテストの知らせが残りうるので、画面の中身だけを見る。）
    const page = document.querySelector('main')?.parentElement as HTMLElement
    // ボタンは、足元の言語の切り替え（SPEC_i18n_v01 A4）だけ。
    const footer = page.querySelector('[data-slot="language-footer"]') as HTMLElement
    expect([...page.querySelectorAll('button')].filter((b) => !footer.contains(b))).toEqual([])
    expect(within(footer).getByRole('navigation', { name: '言葉' })).toBeTruthy()
    const items = [...footer.querySelectorAll('button')]
    expect(items.map((b) => b.lang)).toEqual([...APP_LOCALES])
    expect(items.slice(0, 2).map((b) => b.textContent)).toEqual(['日本語', 'English'])
    expect(within(page).queryByText(/コメント|版の履歴|共有/)).toBeNull()
    expect(unnamedButtons(page)).toEqual([])
  })

  test('人が書いた中身は文字として出す（HTML として解釈しない）', async () => {
    const text = '<img src=x onerror="alert(1)"><script>alert(2)</script>'
    await renderFrame(
      frameServer({ publicView: VIEW({ title: '<b>題</b>', content: { type: 'text', text } }) }),
      '/s/t',
    )
    expect(await screen.findByRole('heading', { level: 1, name: '<b>題</b>' })).toBeTruthy()
    expect(document.querySelector('[data-slot="public-body"]')?.textContent).toBe(text)
    expect(document.querySelector('main img, main script, main b')).toBeNull()
  })

  test('止まったリンク（404）は、どの理由でも「このリンクは使えません」。理由は出さない', async () => {
    await renderFrame(frameServer({ publicView: null }), '/s/gone')
    expect(await screen.findByRole('heading', { level: 1, name: 'このリンクは使えません' })).toBeTruthy()
    expect(screen.queryByRole('note')).toBeNull()
    expect(screen.queryByText(/期限|取り消|外部共有/)).toBeNull()
  })

  test('読めない（503）ときは「今は読めません」と「もう一度」', async () => {
    const server = frameServer({ publicView: VIEW(), fail: 503 })
    await renderFrame(server, '/s/t')
    expect(await screen.findByRole('heading', { level: 1, name: '今は読めません' })).toBeTruthy()
    server.store.fail = 0
    await press(() => fireEvent.click(screen.getByRole('button', { name: 'もう一度' })))
    expect(await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
  })

  test('題を覚えていない固定の版（title: null）は「共有された文書・ボード」と出す（今の題では代えない。直しの一覧の 11）', async () => {
    let { view } = await renderFrame(frameServer({ publicView: VIEW({ title: null }) }), '/s/t')
    expect(await screen.findByRole('heading', { level: 1, name: '共有された文書' })).toBeTruthy()
    expect(document.title).not.toBe('null')
    view.unmount()
    ;({ view } = await renderFrame(
      frameServer({ publicView: VIEW({ kind: 'board', title: null, content: { type: 'board', elements: [] } }) }),
      '/s/t',
    ))
    expect(await screen.findByRole('heading', { level: 1, name: '共有されたボード' })).toBeTruthy()
    view.unmount()
    setLocale('en')
    await renderFrame(frameServer({ publicView: VIEW({ title: null }) }), '/s/t')
    expect(await screen.findByRole('heading', { level: 1, name: 'Shared document' })).toBeTruthy()
  })

  test('空の文書と、段1のボード（いつも空）は、その旨を出す', async () => {
    let { view } = await renderFrame(
      frameServer({ publicView: VIEW({ content: { type: 'text', text: '  ' } }) }),
      '/s/t',
    )
    expect(await screen.findByText('この文書には、まだ何も書かれていません。')).toBeTruthy()
    view.unmount()
    ;({ view } = await renderFrame(
      frameServer({ publicView: VIEW({ kind: 'board', title: '', content: { type: 'board', elements: [] } }) }),
      '/s/t',
    ))
    expect(await screen.findByRole('heading', { level: 1, name: '無題のボード' })).toBeTruthy()
    expect(screen.getByText('このホワイトボードには、まだ何もありません。')).toBeTruthy()
  })
})

describe('新しい形の文書（T2a-5）: サーバーの木を、同じ決まりで確かめて描く', () => {
  const blocks = [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '見出し' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '太字', marks: [{ type: 'bold' }] },
        {
          type: 'text',
          text: '外へ',
          marks: [{ type: 'link', attrs: { href: 'https://example.com/a', target: '_self', rel: 'opener' } }],
        },
        { type: 'text', text: '危ない', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
      ],
    },
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '項目' }] }] }],
    },
    {
      type: 'orderedList',
      attrs: { start: 3 },
      content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '三' }] }] }],
    },
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: true },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '済んだこと' }] }],
        },
      ],
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '列' }] }] },
            {
              type: 'tableCell',
              attrs: { colspan: 1000 },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: '値' }] }],
            },
          ],
        },
      ],
    },
    { type: 'script', content: [{ type: 'text', text: 'alert(3)' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '<img src=x onerror="alert(4)">' }] },
  ]

  test('見出し、リスト、表、リンクが出る。リンクは画面で作り直した rel と target、危ない URL は href なし', async () => {
    await renderFrame(
      frameServer({ publicView: VIEW({ content: { type: 'text', text: '見出し 太字…', blocks } }) }),
      '/s/t',
    )
    await screen.findByRole('heading', { level: 2, name: '見出し' })
    const body = document.querySelector('[data-slot="public-body"]') as HTMLElement
    expect(body.querySelector('strong')?.textContent).toBe('太字')
    expect(body.querySelector('ul li')?.textContent).toBe('項目')
    expect(body.querySelector('ol')?.getAttribute('start')).toBe('3')
    expect((body.querySelector('li[data-type="taskItem"] input') as HTMLInputElement).checked).toBe(true)
    expect(body.querySelector('th')?.textContent).toBe('列')
    // 決まりの外の値（結合 1000）は描かない。
    expect(body.querySelector('td')?.getAttribute('colspan')).toBe('1')
    const links = Array.from(body.querySelectorAll('a'))
    expect(links).toHaveLength(2)
    expect(links[0].getAttribute('href')).toBe('https://example.com/a')
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[0].getAttribute('rel')).toContain('noopener noreferrer')
    expect(links[1].getAttribute('href')).toBeNull()
    expect(links[1].textContent).toBe('危ない')
    // 決まりに無い節は描かない。文字は HTML として解釈しない。
    expect(body.textContent).not.toContain('alert(3)')
    expect(body.querySelector('script, img')).toBeNull()
    expect(body.textContent).toContain('<img src=x onerror="alert(4)">')
  })

  test('前のサーバーの答え（blocks が無い）は、今までどおり文字で出す', async () => {
    await renderFrame(frameServer({ publicView: VIEW() }), '/s/t')
    await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })
    expect(document.querySelector('[data-slot="public-body"]')?.textContent).toBe('1行目\n2行目')
  })
})

// ---------------------------------------------------------------------------------------------
// T2b-8: 新しい形のリンク（/s#印）と、全部の種類の帯（SPEC v08 A4・X12）
// ---------------------------------------------------------------------------------------------

/** 種類ごとの、公開の答えの見本。**種類を足したら、ここに1行**（足さないと下のテストが落ちる。A4 の見張り）。 */
const KIND_VIEWS: Record<PublicView['kind'], PublicView['content']> = {
  doc: { type: 'text', text: '本文', blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '本文' }] }] },
  board: { type: 'board', elements: [] },
  slides: { type: 'slides', slides: [] },
  sheet: { type: 'unsupported' },
  page: { type: 'page', format: 'html', source: '<p>x</p>' },
}

describe('全部の種類の公開の画面に「利用者が作ったもの」の帯がある（A4）', () => {
  test('種類を並べて、古い形・新しい形の両方で、帯と「閲覧のみ」が出る', async () => {
    // 本体の種類の並び（@app/shared）と、保存だけの種類（page）が、見本に全部ある。
    for (const kind of [...ARTIFACT_KINDS, 'page'])
      expect([kind, Object.hasOwn(KIND_VIEWS, kind)]).toEqual([kind, true])
    for (const [kind, content] of Object.entries(KIND_VIEWS) as [PublicView['kind'], PublicView['content']][]) {
      for (const path of ['/s/tok_kind', '/s#tok_kind']) {
        const server = frameServer({ publicView: VIEW({ kind, title: `題-${kind}`, content }) })
        const { view } = await renderFrame(server, path)
        expect(await screen.findByRole('heading', { level: 1, name: `題-${kind}` })).toBeTruthy()
        expect([kind, path, screen.getAllByRole('note')[0].textContent]).toEqual([
          kind,
          path,
          '利用者が作った未検証の内容です。運営は中身を確かめていません。',
        ])
        expect(screen.getByText('閲覧のみ')).toBeTruthy()
        view.unmount()
      }
    }
  })

  test('前のサーバー（中身を出さないシート・ページ）は「まだ見られない」と出す（題の決まりは種類ごと）', async () => {
    // シートは TS-4、ページは TP-4 から中身を出す。前のサーバー（unsupported を返す）でも、帯と題と「まだ見られない」が出る。
    // 題が null なら「共有された…」、空の文字なら、ふだんの「無題の…」（文書・ボード・スライドと同じ）。
    for (const [kind, title, name] of [
      ['sheet', null, '共有されたシート'],
      ['sheet', '', '無題のシート'],
      ['page', null, '共有されたページ'],
      ['page', '', '無題のページ'],
    ] as const) {
      const { view } = await renderFrame(
        frameServer({ publicView: VIEW({ kind, title, content: { type: 'unsupported' } }) }),
        '/s#tok',
      )
      expect(await screen.findByRole('heading', { level: 1, name })).toBeTruthy()
      expect(screen.getByText('この種類は、まだ公開リンクの画面で見られません。')).toBeTruthy()
      view.unmount()
    }
  })

  test('ページ（TP-4）: 枠の上に「パスワードなどを入力しない」の帯と、作った組織の名前。ソースは本体で HTML にしない', async () => {
    setContentOriginForTest(null)
    try {
      const source = '<img src=x onerror="window.__pwnedPublic=1"><script>window.__pwnedPublic=2</script>'
      const { view } = await renderFrame(
        frameServer({
          publicView: VIEW({
            kind: 'page',
            title: '',
            orgName: '見本\u202E株式会社',
            content: { type: 'page', format: 'html', source },
          }),
        }),
        '/s#tok',
      )
      expect(await screen.findByRole('heading', { level: 1, name: '無題のページ' })).toBeTruthy()
      const banner = screen.getByTestId('page-public-banner')
      expect(banner.getAttribute('role')).toBe('note')
      expect(banner.textContent).toContain(
        'このページは、利用者が作ったものです。パスワードなどを入力しないでください。',
      )
      expect(banner.textContent).toContain('作った組織: 見本株式会社')
      expect(screen.getByTestId('page-public-org').tagName).toBe('BDI')
      // 中身のオリジンが無い配置: 枠を立てず、理由を出す。
      expect(await screen.findByText('ページを描く場所が設定されていません')).toBeTruthy()
      expect(document.querySelector('iframe')).toBeNull()
      expect(document.querySelector('img[src="x"]')).toBeNull()
      expect((window as unknown as { __pwnedPublic?: number }).__pwnedPublic).toBeUndefined()
      view.unmount()
      // 組織の名前が無い（人ごとの組織）なら、帯だけ。
      const again = await renderFrame(
        frameServer({
          publicView: VIEW({
            kind: 'page',
            title: 'x',
            orgName: null,
            content: { type: 'page', format: 'html', source: '' },
          }),
        }),
        '/s#tok',
      )
      expect((await screen.findByTestId('page-public-banner')).textContent).not.toContain('作った組織')
      again.view.unmount()
    } finally {
      setContentOriginForTest(undefined)
    }
  })

  test('サインインしていない人（Access の後ろ）: ページの枠は、答えの contentOrigin で立つ。/api/config は読まない', async () => {
    setContentOriginForTest(undefined)
    try {
      const server = frameServer({
        publicView: VIEW({
          kind: 'page',
          title: 'x',
          contentOrigin: 'http://127.0.0.1:9',
          content: { type: 'page', format: 'html', source: '<p>a</p>' },
        }),
      })
      const { view } = await renderFrame(server, '/s#tok')
      await waitFor(() =>
        expect(document.querySelector('iframe')?.getAttribute('src')).toStartWith('http://127.0.0.1:9/'),
      )
      expect(screen.queryByText('ページを描く場所が設定されていません')).toBeNull()
      expect(server.calls.filter((c) => c.path.startsWith('/api/config'))).toEqual([])
      view.unmount()
    } finally {
      setContentOriginForTest(undefined)
    }
  })

  test('HTML のスライドがあるデッキ（TG-5）: 「利用者が作ったもの」の帯と組織の名前。HTML のスライドは題と本文の行で出る', async () => {
    setContentOriginForTest(null)
    try {
      const slides = [
        { layout: 'title', slots: [{ slot: 'title', text: '表紙' }] },
        { layout: 'html', html: '<h1>売上の山</h1><p>前の年より<script>x</script> 2 割</p>', title: '売上の山' },
      ]
      const { view } = await renderFrame(
        frameServer({
          publicView: VIEW({ kind: 'slides', title: 'デッキ', orgName: '見本株式会社', content: { type: 'slides', slides } }),
        }),
        '/s#tok',
      )
      expect(await screen.findByRole('heading', { level: 1, name: 'デッキ' })).toBeTruthy()
      const banner = screen.getByTestId('page-public-banner')
      expect(banner.textContent).toContain(
        'このスライドは、利用者が作ったものです。パスワードなどを入力しないでください。',
      )
      expect(banner.textContent).toContain('作った組織: 見本株式会社')
      const deck = screen.getByTestId('public-slides')
      expect(within(deck).getByTestId('slide-html').textContent).toContain('売上の山')
      expect(document.querySelector('iframe')).toBeNull()
      expect(document.querySelector('script')?.textContent ?? '').not.toBe('x')
      view.unmount()
      // HTML のスライドが無いデッキには、この帯は出ない。
      const again = await renderFrame(
        frameServer({
          publicView: VIEW({ kind: 'slides', title: 'デッキ', orgName: '見本株式会社', content: { type: 'slides', slides: [slides[0]] } }),
        }),
        '/s#tok',
      )
      expect(await screen.findByRole('heading', { level: 1, name: 'デッキ' })).toBeTruthy()
      expect(screen.queryByTestId('page-public-banner')).toBeNull()
      again.view.unmount()
    } finally {
      setContentOriginForTest(undefined)
    }
  })
})

describe('新しい形のリンク（/s#印。T2b-8、X12）', () => {
  test('印は # から読み、/s/~/content にヘッダーで送る。道にも問い合わせにも印を入れず、Referer も送らない', async () => {
    const token = 'abc_DEF-123xyz'
    const server = frameServer({ publicView: VIEW() })
    await renderFrame(server, `/s#${token}`)
    expect(await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
    const call = server.calls.find((c) => c.path.startsWith('/s/'))
    expect(call?.path).toBe('/s/~/content')
    expect(call?.linkToken).toBe(token)
    expect(call?.accept).toBe('application/json')
    expect(call?.referrerPolicy).toBe('no-referrer')
    expect(call?.credentials).toBe('omit')
    for (const c of server.calls) expect(c.path).not.toContain(token)
  })

  test('# が空なら、読みに行かずに「このリンクは使えません」', async () => {
    const server = frameServer({ publicView: VIEW() })
    await renderFrame(server, '/s')
    expect(await screen.findByRole('heading', { level: 1, name: 'このリンクは使えません' })).toBeTruthy()
    expect(server.calls.filter((c) => c.path.startsWith('/s/'))).toEqual([])
  })

  test('画像の署名の道の期限の前に、答えを静かに取り直す（読み込み中に戻らない）', async () => {
    const realSetTimeout = globalThis.setTimeout
    const timers: { fn: () => void; ms: number }[] = []
    globalThis.setTimeout = ((fn: () => void, ms: number) => {
      if (ms >= 15_000) {
        timers.push({ fn, ms })
        return 0
      }
      return realSetTimeout(fn, ms)
    }) as typeof setTimeout
    try {
      const expire = new Date(Date.now() + 10 * 60_000).toISOString()
      const server = frameServer({ publicView: VIEW({ files: {}, filesExpireAt: expire }) })
      await renderFrame(server, '/s#tok_refresh')
      expect(await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
      const reads = () => server.calls.filter((c) => c.path === '/s/~/content').length
      expect(reads()).toBe(1)
      const timer = timers.at(-1)
      expect(timer).toBeTruthy()
      // 期限の1分前ごろ（9分後）。
      expect(timer!.ms).toBeGreaterThan(8 * 60_000)
      expect(timer!.ms).toBeLessThanOrEqual(9 * 60_000)
      await act(async () => timer!.fn())
      expect(reads()).toBe(2)
      expect(screen.queryByText('読み込み中…')).toBeNull()
      expect(screen.getByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  })

  test('静かな取り直しが失敗したら、少し後にもう一度取り直す（レビュー1の3）', async () => {
    const realSetTimeout = globalThis.setTimeout
    const timers: { fn: () => void; ms: number }[] = []
    globalThis.setTimeout = ((fn: () => void, ms: number) => {
      if (ms >= 15_000) {
        timers.push({ fn, ms })
        return 0
      }
      return realSetTimeout(fn, ms)
    }) as typeof setTimeout
    try {
      const expire = new Date(Date.now() + 10 * 60_000).toISOString()
      const server = frameServer({ publicView: VIEW({ files: {}, filesExpireAt: expire }) })
      await renderFrame(server, '/s#tok_retry')
      expect(await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
      const reads = () => server.calls.filter((c) => c.path === '/s/~/content').length
      server.store.fail = 503
      await act(async () => timers.at(-1)!.fn())
      expect(reads()).toBe(2)
      // 中身は残る。やり直しの時計（15秒）が掛かる。
      expect(screen.getByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
      const again = timers.at(-1)!
      expect(again.ms).toBe(15_000)
      server.store.fail = 0
      await act(async () => again.fn())
      expect(reads()).toBe(3)
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  })

  test('画像が読めなかったら答えを静かに取り直す（続けては読まない）', async () => {
    // happy-dom は画像を読もうとして、すぐ失敗の出来事を起こす。それを「署名の道が切れた」の代わりに使う。
    const A = '0123456789abcdef0123456789abcdef'
    const content = {
      type: 'text' as const,
      text: '［画像: 図］',
      blocks: [{ type: 'image', attrs: { attachment: A, alt: '図' } }],
    }
    const view = VIEW({ content, files: { [A]: '/s/~/f/v1.0a1b2c3d.AAAA.first' }, filesExpireAt: null })
    const server = frameServer({ publicView: view })
    await renderFrame(server, '/s#tok_img')
    expect(await screen.findByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
    const reads = () => server.calls.filter((c) => c.path === '/s/~/content').length
    await waitFor(() => expect(reads()).toBe(2))
    // 取り直した後の画像も読めないが、15秒の間は、もう読みに行かない。中身は出たまま（読み込み中に戻らない）。
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(reads()).toBe(2)
    expect(screen.getByRole('heading', { level: 1, name: '見積もりの下書き' })).toBeTruthy()
    expect(screen.getByText('［画像: 図］')).toBeTruthy()
  })
})
