// 前の版の中身を見る（T2b-3）。版の履歴の欄の「見る」→ 紙の場所に、読むだけの版。
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import { frameServer, info, press, renderFrame, unnamedButtons, version, withRole } from '@/shell/topbar/testing'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
  setSystemTime(new Date('2026-11-25T03:00:00.000Z'))
})

afterEach(() => {
  setSystemTime()
})

const SAMPLE = () => [version(1), version(2), version(3)]
const ATT = 'a'.repeat(32)

async function openHistory() {
  await screen.findByText('doc body')
  await press(() => fireEvent.keyDown(screen.getByRole('button', { name: 'そのほかの操作' }), { key: 'Enter' }))
  const menu = await screen.findByRole('menu')
  await press(() => fireEvent.click(within(menu).getByRole('menuitem', { name: '版の履歴' })))
  const panel = await screen.findByRole('complementary', { name: '版の履歴' })
  await waitFor(() => expect(within(panel).queryByText('版の履歴を読み込み中…')).toBeNull())
  return panel
}

const viewer = () => document.querySelector('[data-slot="version-viewer"]') as HTMLElement | null

async function view(panel: HTMLElement, no: number) {
  const button = within(panel).getByRole('button', { name: new RegExp(`^版 ${no}（.+）を見る$`) })
  button.focus()
  await press(() => fireEvent.click(button))
  await waitFor(() => expect(viewer()).toBeTruthy())
  await waitFor(() => expect(viewer()?.querySelector('[data-slot="version-body"]')).toBeTruthy())
  return { button, root: viewer() as HTMLElement }
}

describe('前の版を見る（T2b-3）', () => {
  test('「見る」で、紙の場所に版の中身を読むだけで出す。編集の画面は隠れ、Esc で戻る', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 3 })
    await renderFrame(server)
    const panel = await openHistory()
    const { button, root } = await view(panel, 2)
    expect(server.calls.some((c) => c.method === 'GET' && c.path === '/api/artifacts/d1/versions/2')).toBe(true)
    expect(within(root).getByText('版 2 の中身')).toBeTruthy()
    expect(within(root).getByRole('heading', { level: 1 }).textContent).toBe('版 2: 題 2')
    await waitFor(() => expect(document.activeElement?.hasAttribute('data-version-heading')).toBe(true))
    // 読むだけ: 入力の欄・書き換えられる所が無い。
    expect(root.querySelector('input:not([disabled]), textarea, [contenteditable="true"]')).toBeNull()
    // 中の画面（編集）は隠す（消さない）。
    expect(screen.getByText('doc body').closest('.hidden')).toBeTruthy()
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(unnamedButtons(root)).toEqual([])
    await press(() => fireEvent.keyDown(root, { key: 'Escape' }))
    expect(viewer()).toBeNull()
    expect(screen.getByText('doc body').closest('.hidden')).toBeNull()
    // 欄は開いたまま。焦点は押した「見る」へ戻る。
    expect(screen.getByRole('complementary', { name: '版の履歴' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement === button).toBe(true))
  })

  test('閲覧の人は読めて、戻せない（版の画面にも行にも「この版に戻す」が無い）', async () => {
    await renderFrame(frameServer({ artifact: withRole('viewer'), versions: SAMPLE(), current: 3 }))
    const panel = await openHistory()
    const { root } = await view(panel, 1)
    expect(within(root).getByText('版 1 の中身')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /に戻す/ })).toBeNull()
  })

  test('編集の人は、見てから「この版に戻す」を押せる（確かめの窓は出さない）。戻すと版の画面を閉じ、一覧に新しい版', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 3 })
    await renderFrame(server)
    const panel = await openHistory()
    const { root } = await view(panel, 1)
    await press(() => fireEvent.click(within(root).getByRole('button', { name: 'この版に戻す' })))
    await waitFor(() =>
      expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/artifacts/d1/versions/1/restore')).toBe(
        true,
      ),
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(await screen.findByText('版 1 に戻しました')).toBeTruthy()
    await waitFor(() => expect(viewer()).toBeNull())
    await waitFor(() => expect(within(panel).getByText('版 4')).toBeTruthy())
    // 「元に戻す」で、戻す前の版（3）に戻せる。
    const toastItem = screen.getByText('版 1 に戻しました').closest('li') as HTMLElement
    await press(() => fireEvent.click(within(toastItem).getByRole('button', { name: '元に戻す' })))
    await waitFor(() =>
      expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/artifacts/d1/versions/3/restore')).toBe(
        true,
      ),
    )
  })

  test('今の版を見るときは「今の版」の札だけで、戻すボタンは無い', async () => {
    await renderFrame(frameServer({ versions: SAMPLE(), current: 3 }))
    const panel = await openHistory()
    const { root } = await view(panel, 3)
    expect(within(root).getByText('今の版')).toBeTruthy()
    expect(within(root).queryByRole('button', { name: 'この版に戻す' })).toBeNull()
  })

  test('危ないリンクは動かない。知らない節・属性は描かない。画像はその文書の添付の URL だけ', async () => {
    const blocks = [
      {
        type: 'paragraph',
        attrs: { onclick: 'alert(1)', style: 'color:red' },
        content: [
          { type: 'text', text: 'bad', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
          { type: 'text', text: 'data', marks: [{ type: 'link', attrs: { href: 'data:text/html,<b>x</b>' } }] },
          { type: 'text', text: 'good', marks: [{ type: 'link', attrs: { href: 'https://example.com/a' } }] },
        ],
      },
      { type: 'script', content: [{ type: 'text', text: 'SCRIPT_TEXT' }] },
      { type: 'iframe', attrs: { src: 'https://evil.example' } },
      { type: 'paragraph', content: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] },
      { type: 'image', attrs: { attachment: ATT, alt: '図', src: 'https://evil.example/x.png' } },
      { type: 'image', attrs: { attachment: 'javascript:alert(1)', alt: '悪い画像' } },
    ]
    await renderFrame(
      frameServer({
        versions: SAMPLE(),
        current: 3,
        versionContent: { 2: { type: 'doc', form: 'editor', tabs: [{ title: '', blocks }], skipped: 1 } },
      }),
    )
    const panel = await openHistory()
    const { root } = await view(panel, 2)
    const links = Array.from(root.querySelectorAll('a'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual([null, null, 'https://example.com/a'])
    expect(links[2].getAttribute('rel')).toContain('noopener')
    expect(root.querySelector('script, iframe, [onclick], [style*="red"]')).toBeNull()
    expect(root.textContent).not.toContain('SCRIPT_TEXT')
    // 文字は文字のまま（HTML として解釈しない）。
    expect(within(root).getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    // happy-dom は画像を読まずに失敗にする（代替の文字に替わる）。よその URL の img が無いことだけを見る。
    // 実際の src（その文書の添付の URL）は、ブラウザーのテスト（e2e/history-view.spec.ts）で確かめる。
    for (const img of Array.from(root.querySelectorAll('img'))) {
      expect(img.getAttribute('src')).toBe(`/api/artifacts/d1/attachments/${ATT}`)
    }
    expect(root.innerHTML).not.toContain('evil.example')
    expect(within(root).getByText('［画像: 悪い画像］')).toBeTruthy()
    expect(within(root).getByText('読めない部分が 1 か所あり、出していません。')).toBeTruthy()
  })

  test('古い決まりの版（段1の素の文字を変換した段落）も、タブが2つの版も見える', async () => {
    const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
    await renderFrame(
      frameServer({
        versions: SAMPLE(),
        current: 3,
        versionContent: {
          1: {
            type: 'doc',
            form: 'plain',
            tabs: [{ title: '', blocks: [para('段1の一行目'), para('二行目')] }],
            skipped: 0,
          },
          2: {
            type: 'doc',
            form: 'editor',
            tabs: [
              { title: '本文', blocks: [para('一つ目')] },
              { title: '', blocks: [para('二つ目')] },
            ],
            skipped: 0,
          },
        },
      }),
    )
    const panel = await openHistory()
    let { root } = await view(panel, 1)
    expect(within(root).getByText('段1の一行目')).toBeTruthy()
    expect(within(root).getByText('二行目')).toBeTruthy()
    ;({ root } = await view(panel, 2))
    expect(within(root).getByRole('region', { name: '本文' })).toBeTruthy()
    expect(within(root).getByRole('region', { name: 'タブ 2' })).toBeTruthy()
    expect(within(root).getByText('二つ目')).toBeTruthy()
  })

  test('見られない版（404）と、出せない版（422）は、そう伝える', async () => {
    await renderFrame(frameServer({ versions: SAMPLE(), current: 3, versionContent: { 1: 404, 2: 422 } }))
    const panel = await openHistory()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 1（.+）を見る$/ })))
    expect(await screen.findByText('この版は見られません。')).toBeTruthy()
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: /^版 2（.+）を見る$/ })))
    expect(await screen.findByText('この版の中身は、画面に出せません。')).toBeTruthy()
  })

  test('ボード・スライド・シート・ページ（TC-8）も「見る」で、その種類の読むだけの部品で出す', async () => {
    // 後から読み込む部品を、先に読み込んでおく（読み込みの速さで結果が変わらないように。待つのは、部品が出たこと）。
    await Promise.all([
      import('@/slides/present/public-deck'),
      import('@/sheet/public-sheet'),
      import('@/page/page-view'),
    ])
    const cases = [
      {
        kind: 'board' as const,
        // 描く部品（Excalidraw）は、ここでは読み込めない（ブラウザーのテスト e2e/history-view-kinds.spec.ts で見る）。空のボード。
        content: { type: 'board', elements: [], skipped: 0 },
        check: (root: HTMLElement) => expect(within(root).getByText('この版は、中身が空です。')).toBeTruthy(),
      },
      {
        kind: 'slides' as const,
        content: {
          type: 'slides',
          slides: [
            {
              layout: 'title',
              slots: [
                { name: 'title', nodes: [{ type: 'paragraph', content: [{ type: 'text', text: '版2の表紙' }] }] },
              ],
            },
          ],
          skipped: 0,
        },
        // 部品は後から読み込む（束を分ける）。読み込み中の文ではなく、部品が描いたスライドが出るのを待つ。
        check: async (root: HTMLElement) => {
          await waitFor(() => expect(root.querySelector('[data-testid="slide-picture"]')).toBeTruthy())
          expect(within(root).getAllByText('版2の表紙').length).toBeGreaterThan(0)
        },
      },
      {
        kind: 'sheet' as const,
        // シートが1つあるブック（シートが無いブックは、部品が「シートがまだありません」だけを出し、表の印が出ない）。
        content: {
          type: 'sheet',
          book: { timezone: 'Asia/Tokyo', sheets: [{ name: '表', rows: 2, cols: 2, cells: [] }] },
          skipped: 0,
        },
        check: async (root: HTMLElement) => {
          await waitFor(() => expect(root.querySelector('[data-testid="public-sheet"]')).toBeTruthy())
        },
      },
      {
        kind: 'page' as const,
        content: { type: 'page', format: 'html', source: '<script>window.__pwned = 1</script><b>page</b>', skipped: 0 },
        check: (root: HTMLElement) => {
          // 帯は、いつも出す。ソースは本体の画面に入れない（中身のオリジンの枠にだけ渡す）。
          expect(within(root).getByTestId('page-public-banner')).toBeTruthy()
          expect(document.body.innerHTML).not.toContain('__pwned')
          expect(root.querySelector('script')).toBeNull()
          expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined()
        },
      },
    ]
    for (const c of cases) {
      const server = frameServer({
        artifact: info({ id: 'x1', kind: c.kind }),
        versions: SAMPLE(),
        current: 3,
        versionContent: { 2: c.content },
      })
      const { view: rendered } = await renderFrame(server, '/d/x1')
      const panel = await openHistory()
      const { root } = await view(panel, 2)
      expect(server.calls.some((x) => x.method === 'GET' && x.path === '/api/artifacts/x1/versions/2')).toBe(true)
      expect(within(root).getByRole('heading', { level: 1 }).textContent).toBe('版 2: 題 2')
      await c.check(root)
      // 読むだけ: 中身を書き換える欄が無い（シートの「名前の欄」は番地へ移るだけの欄。数式の欄は読むだけ）。編集の画面は隠したまま。
      expect(
        root.querySelector(
          'input:not([disabled]):not([readonly]):not([data-testid="sheet-name-box"]), textarea:not([readonly]), [contenteditable="true"]',
        ),
      ).toBeNull()
      expect(screen.getByText('doc body').closest('.hidden')).toBeTruthy()
      rendered.unmount()
    }
  })

  test('版の画面の幅: 文書は紙の幅、スライド・ページ・ボードは広く、シートは全部', async () => {
    const { versionViewWidth } = await import('./views')
    expect(versionViewWidth('doc')).toBe('max-w-3xl')
    expect(versionViewWidth('board')).toBe('max-w-5xl')
    expect(versionViewWidth('slides')).toBe('max-w-5xl')
    expect(versionViewWidth('page')).toBe('max-w-5xl')
    expect(versionViewWidth('sheet')).toBe('max-w-none')
  })

  test('スライドの版は、その版のテーマ（と共通の CSS）で描く（TJ-12）', async () => {
    await import('@/slides/present/public-deck')
    const server = frameServer({
      artifact: info({ id: 'x1', kind: 'slides' }),
      versions: SAMPLE(),
      current: 3,
      versionContent: {
        2: {
          type: 'slides',
          slides: [{ layout: 'html', html: '<section><h1>版2の HTML</h1></section>' }],
          theme: {
            colors: { bg: '#102030', text: '#ffffff', muted: '#d0d0d0', accent: '#ffffff', onAccent: '#102030' },
          },
          css: '.slide{padding:10px}',
          skipped: 0,
        },
      },
    })
    await renderFrame(server, '/d/x1')
    const panel = await openHistory()
    const { root } = await view(panel, 2)
    await waitFor(() => expect(root.querySelector('[data-testid="slide-html"]')).toBeTruthy())
    const drawn = [...root.querySelectorAll<HTMLElement>('[data-testid="slide-html"]')]
    expect(
      drawn.some(
        (el) =>
          el.style.background.replace(/\s/g, '').toLowerCase().includes('rgb(16,32,48)') ||
          el.style.background.toLowerCase().includes('#102030'),
      ),
    ).toBe(true)
  })

  test('表に無い種類（これから作る種類）の行には「見る」が無く、今までどおり確かめてから戻す', async () => {
    const server = frameServer({
      artifact: info({ id: 'f1', kind: 'folder' as never }),
      versions: SAMPLE(),
      current: 3,
    })
    await renderFrame(server, '/d/f1')
    const panel = await openHistory()
    expect(within(panel).queryByRole('button', { name: /を見る$/ })).toBeNull()
    expect(within(panel).getByRole('button', { name: /^版 1（.+）に戻す$/ })).toBeTruthy()
  })

  test('欄を閉じると、前の版の表示も閉じる', async () => {
    await renderFrame(frameServer({ versions: SAMPLE(), current: 3 }))
    const panel = await openHistory()
    await view(panel, 1)
    await press(() => fireEvent.click(within(panel).getByRole('button', { name: '版の履歴を閉じる' })))
    expect(viewer()).toBeNull()
    expect(screen.getByText('doc body').closest('.hidden')).toBeNull()
  })
})

describe('版の画面の「元に戻す」は、戻す直前の中身へ（T2b-3a。SPEC v06 R26）', () => {
  /** 知らせの「元に戻す」を押す。 */
  async function undo(text: string) {
    const toastItem = (await screen.findByText(text)).closest('li') as HTMLElement
    await press(() => fireEvent.click(within(toastItem).getByRole('button', { name: '元に戻す' })))
  }
  const posted = (server: ReturnType<typeof frameServer>) =>
    server.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/restore')).map((c) => c.path)

  test('開いた後に、ほかの人が版を足し、さらに版になっていない直しがある → 「元に戻す」は、戻す前に写した版へ', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 3 })
    await renderFrame(server)
    const panel = await openHistory()
    const { root } = await view(panel, 1)
    // 版の画面を開いた後に、B が本文を直す: 版 4 が保存され、さらに版になっていない直しが残る。
    server.store.versions = [...server.store.versions, version(4)]
    server.store.current = 4
    server.store.unsaved = true
    await press(() => fireEvent.click(within(root).getByRole('button', { name: 'この版に戻す' })))
    // 部屋は、戻す前に B の直しを版 5 に写し、戻した中身を版 6 にする。
    await screen.findByText('版 1 に戻しました')
    await undo('版 1 に戻しました')
    // 開いたときの版 3 でも、保存済みの版 4 でもなく、戻す直前の中身（版 5）へ。
    await waitFor(() =>
      expect(posted(server)).toEqual(['/api/artifacts/d1/versions/1/restore', '/api/artifacts/d1/versions/5/restore']),
    )
  })

  test('開いた後に、ほかの人の直しが版になっていなくても（保存は無い）、写した版へ戻る', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 3 })
    await renderFrame(server)
    const panel = await openHistory()
    const { root } = await view(panel, 2)
    server.store.unsaved = true
    await press(() => fireEvent.click(within(root).getByRole('button', { name: 'この版に戻す' })))
    await undo('版 2 に戻しました')
    await waitFor(() => expect(posted(server)).toContain('/api/artifacts/d1/versions/4/restore'))
    expect(posted(server)).not.toContain('/api/artifacts/d1/versions/3/restore')
  })

  test('「元に戻す」の知らせには、もう「元に戻す」を付けない', async () => {
    const server = frameServer({ versions: SAMPLE(), current: 3 })
    await renderFrame(server)
    const panel = await openHistory()
    const { root } = await view(panel, 1)
    await press(() => fireEvent.click(within(root).getByRole('button', { name: 'この版に戻す' })))
    await undo('版 1 に戻しました')
    const back = (await screen.findByText('版 3 に戻しました')).closest('li') as HTMLElement
    expect(within(back).queryByRole('button', { name: '元に戻す' })).toBeNull()
  })
})

describe('「元に戻す」は、部屋が答えた「戻す直前の版」へ（TC-8。SPEC v08 の A8）', () => {
  async function undo(text: string) {
    const toastItem = (await screen.findByText(text)).closest('li') as HTMLElement
    await press(() => fireEvent.click(within(toastItem).getByRole('button', { name: '元に戻す' })))
  }
  const posted = (server: ReturnType<typeof frameServer>) =>
    server.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/restore')).map((c) => c.path)

  test('答えの番号を使い、一覧を読み直さない（番号が始め直した文書で、改訂番号の同じ古い版を選ばない）', async () => {
    // 一覧から選ぶと版 3 になる形（どの版も rev が同じ）だが、部屋は版 2 を写したと答える。
    const server = frameServer({
      versions: [version(1, { rev: 5 }), version(2, { rev: 5 }), version(3, { rev: 5 })],
      current: 3,
      beforeRestore: 2,
    })
    await renderFrame(server)
    const panel = await openHistory()
    const { root } = await view(panel, 1)
    await press(() => fireEvent.click(within(root).getByRole('button', { name: 'この版に戻す' })))
    await screen.findByText('版 1 に戻しました')
    const listsBefore = server.calls.filter((c) => c.method === 'GET' && /\/versions\?/.test(c.path)).length
    await undo('版 1 に戻しました')
    await waitFor(() =>
      expect(posted(server)).toEqual(['/api/artifacts/d1/versions/1/restore', '/api/artifacts/d1/versions/2/restore']),
    )
    // 「元に戻す」のために一覧を読んでいない（戻した後の読み直しは、別に1回ありうる）。
    const listsAfterUndoClick = server.calls.filter((c) => c.method === 'GET' && /\/versions\?/.test(c.path)).length
    expect(listsAfterUndoClick - listsBefore).toBeLessThanOrEqual(1)
  })

  test('答えに番号が無い（前のサーバー）・null のときは、今までどおり一覧から選ぶ', async () => {
    for (const beforeRestore of ['absent', null] as const) {
      const server = frameServer({ versions: SAMPLE(), current: 3, beforeRestore })
      const { view: rendered } = await renderFrame(server)
      const panel = await openHistory()
      const { root } = await view(panel, 1)
      server.store.unsaved = true
      await press(() => fireEvent.click(within(root).getByRole('button', { name: 'この版に戻す' })))
      await undo('版 1 に戻しました')
      await waitFor(() => expect(posted(server)).toContain('/api/artifacts/d1/versions/4/restore'))
      rendered.unmount()
    }
  })
})
