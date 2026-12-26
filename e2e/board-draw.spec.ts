// T3a-5: ボードの描く部品（Excalidraw）を、本物の部屋で（SPEC v06 3章の T3a-5 の判定、2.4、2.5、3a 章 R7）。
// 書体は自分の所から（外の出どころへの通信が1つも無い）、埋め込みと画像は入らない、閲覧・コメントの人は読むだけ、
// 公開リンクで読むだけで出る、文書から画面の中の移動で開いても描ける、束の大きさと起動の時間。
import { expect, test } from '@playwright/test'
import {
  api,
  boardRegion,
  createBoard,
  drawRect,
  focusCanvas,
  inkCount,
  inkOnElement,
  MIO,
  openBoard,
  REAL,
  type Side,
  share,
  signIn,
  UME,
  waitCanvas,
} from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

const shots = process.env.BOARD_SCREENSHOTS
const live = (side: Side) => side.room().elements()

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
    expect(s.skipped(), 'frames the test could not read').toBe(0)
  }
  for (const s of sides) await s.context.close()
}

/** 要素の左の辺の真ん中（画面の点）。 */
async function edgeOf(side: Side, el: { x: number; y: number; height: number }) {
  const box = await side.page.locator('canvas.excalidraw__canvas.static').boundingBox()
  if (!box) throw new Error('no canvas')
  return { x: box.x + el.x, y: box.y + el.y + el.height / 2 }
}

test('draws with the look C typeface served from here, plain lines, and the colours Excalidraw writes pass the room', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  await expect(boardRegion(ume.page)).toBeVisible()

  // 四角 → 部屋に入る。手書き風なし（roughness 0）。
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 410, y: 350 })
  await expect.poll(() => live(ume).length).toBe(1)
  // 画面は自分の更新を W（部屋の既定 500 ms）の間まとめて送る（TY-1）。描き始めの1通はすぐ、描き終わりの大きさは W の後に
  // 届く。描き終わりの大きさになってから読む。
  await expect.poll(() => (live(ume)[0]?.width ?? 0) > 100 && (live(ume)[0]?.height ?? 0) > 60).toBe(true)
  const rect = live(ume)[0]!
  expect(rect.roughness).toBe(0)
  await expect.poll(() => inkOnElement(ume.page, rect)).toBe(true)

  // 色: Excalidraw の線の色と背景の色を選ぶ → 部屋が断らずに受け取る（@app/board の COLOR_RE と、0.18.1 が書く値の照らし）。
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('v')
  const at = await edgeOf(ume, rect)
  await ume.page.mouse.click(at.x, at.y)
  for (const color of ['#e03131', '#2f9e44', '#1971c2', '#f08c00', '#1e1e1e']) {
    await ume.page.getByTestId(`color-top-pick-${color}`).first().click()
    await expect.poll(() => live(ume)[0]?.strokeColor).toBe(color)
  }
  for (const color of ['#ffc9c9', '#b2f2bb', '#a5d8ff', '#ffec99', 'transparent']) {
    await ume.page.getByTestId(`color-top-pick-${color}`).last().click()
    await expect.poll(() => live(ume)[0]?.backgroundColor).toBe(color)
  }

  // 文字: 書体の番号は 2（Helvetica の名前。見た目 C の Inter と Noto Sans JP に結びつけてある）。
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('t')
  await ume.page.mouse.click(600, 300)
  await ume.page.keyboard.type('こんにちは Board 123')
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => live(ume).find((e) => e.type === 'text')?.text).toBe('こんにちは Board 123')
  const text = live(ume).find((e) => e.type === 'text')!
  expect(text.fontFamily).toBe(2)

  // 「書体が出るか」（SPEC v06 2.4。Excalidraw の版を上げるたびに回す）: 名前「Helvetica」で読み込んだ書体の幅が、
  // 見た目 C の書体（かなは Noto Sans JP、英数字は Inter）の幅と同じ。ファイルは自分の所の /fonts/v<番号>/ から。
  await expect
    .poll(() => ume.page.evaluate(() => document.fonts.check('20px Helvetica', 'こんにちは Board')))
    .toBe(true)
  const widths = await ume.page.evaluate(async () => {
    await document.fonts.load('20px "Noto Sans JP"', 'こんにちは')
    await document.fonts.load('20px Inter', 'Board')
    const ctx = document.createElement('canvas').getContext('2d')!
    const w = (font: string, s: string) => {
      ctx.font = font
      return Math.round(ctx.measureText(s).width * 100) / 100
    }
    return {
      kana: [w('20px Helvetica', 'こんにちは'), w('20px "Noto Sans JP"', 'こんにちは')],
      latin: [w('20px Helvetica', 'Board 123'), w('20px Inter', 'Board 123')],
      files: performance
        .getEntriesByType('resource')
        .map((e) => new URL(e.name).pathname)
        .filter((p) => p.endsWith('.woff2')),
    }
  })
  expect(widths.kana[0]).toBe(widths.kana[1])
  expect(widths.latin[0]).toBe(widths.latin[1])
  expect(widths.files.length).toBeGreaterThan(0)
  for (const f of widths.files) expect(f).toMatch(/^\/(fonts\/v\d+\/|assets\/)/)

  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-5_01_描いたボード.png` })
  await done(ume)
})

test('embeds and images do not get onto the board (setting, binding and room)', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await expect.poll(() => live(ume).length).toBe(1)

  // 1) 埋め込みの道具（Excalidraw の「その他のツール」→「Web埋め込み」）は、T3a-6 から画面に無い（Excalidraw の上の帯ごと
  //    隠した。board.css）。道具が選べないことを見る（キーの道具も無い）。つなぎの守りは binding.test の「an embed」で見る。
  await focusCanvas(ume.page)
  await expect(ume.page.getByRole('button', { name: 'その他のツール' })).toHaveCount(0)
  await expect(ume.page.getByTestId('toolbar-embeddable').filter({ visible: true })).toHaveCount(0)

  // 2) 枠のコードと、動画の URL を貼る（設定が埋め込みにしない）。3) 画像のファイルを貼る。
  await focusCanvas(ume.page)
  await ume.page.evaluate(async () => {
    const paste = (dt: DataTransfer) =>
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    const html = new DataTransfer()
    html.setData('text/plain', '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>')
    paste(html)
    await new Promise((r) => setTimeout(r, 300))
    const url = new DataTransfer()
    url.setData('text/plain', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    paste(url)
    await new Promise((r) => setTimeout(r, 300))
    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0),
    )
    const file = new DataTransfer()
    file.items.add(new File([png], 'dot.png', { type: 'image/png' }))
    paste(file)
    await new Promise((r) => setTimeout(r, 800))
  })
  await ume.page.waitForTimeout(800)

  const types = ume
    .room()
    .all()
    .map((e) => e.type)
  expect(types).not.toContain('embeddable')
  expect(types).not.toContain('iframe')
  expect(types).not.toContain('image')
  // 部屋に断られていない（断られると、画面は手元を捨ててつなぎ直す）。
  expect(ume.connections()).toBe(1)
  // 「置いたものは外しました」の知らせは、T3a-5 では 1) の埋め込みの道具で置いたときに出ていた。T3a-6 で道具ごと画面から
  // 無くなり、貼り付け（2・3）は Excalidraw が埋め込み・画像の要素を作らない（設定で切ってある）ので、外すものが無く、知らせも
  // 出ない。つなぎが外して知らせる動きは binding.test（an embed (and an image)…）で見る。
  await expect(ume.page.getByText('埋め込みと画像は、まだボードに置けません。置いたものは外しました。')).toHaveCount(0)
  if (shots) await ume.page.screenshot({ path: `${shots}/T3a-5_03_埋め込みは置けない.png` })
  await done(ume)
})

test('a viewer and a commenter see the board read only: no tools, and nothing they do is written', async ({
  browser,
}) => {
  const mio = await signIn(browser, MIO)
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await share(ume.page, id, MIO, 'viewer')
  await openBoard(ume, id)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await expect.poll(() => live(ume).length).toBe(1)

  for (const role of ['viewer', 'commenter'] as const) {
    if (role === 'commenter') {
      const shares = await api<{ items: { id: string; subject: { email?: string } }[]; metaRev: number }>(
        ume.page,
        'GET',
        `/api/artifacts/${id}/shares`,
      )
      const row = shares.json.items.find((s) => s.subject.email === MIO.email)!
      const res = await api(ume.page, 'PATCH', `/api/shares/${row.id}`, {
        metaRev: shares.json.metaRev,
        role: 'commenter',
      })
      expect(res.status, JSON.stringify(res.json)).toBeLessThan(300)
    }
    await openBoard(mio, id)
    await expect(mio.page.getByText('読むだけ', { exact: true })).toBeVisible()
    // 読むだけの表示: 道具の帯（Excalidraw の「矩形」など、T3a-6 の下の浮く帯）が無い。
    await expect(mio.page.getByRole('radio', { name: /矩形/ })).toHaveCount(0)
    await expect(mio.page.getByRole('toolbar', { name: 'ボードの道具' })).toHaveCount(0)
    await expect.poll(() => live(mio).length).toBe(1)
    await expect.poll(() => inkCount(mio.page)).toBeGreaterThan(50)
    // キーとドラッグを試しても、何も書かない。
    const before = mio.room().sent
    await focusCanvas(mio.page)
    await mio.page.keyboard.press('r')
    await mio.page.mouse.move(600, 300)
    await mio.page.mouse.down()
    await mio.page.mouse.move(760, 420, { steps: 6 })
    await mio.page.mouse.up()
    await mio.page.keyboard.press('Delete')
    await mio.page.waitForTimeout(500)
    expect(mio.room().sent - before).toBe(0)
    expect(live(ume).length).toBe(1)
    if (shots && role === 'viewer') await mio.page.screenshot({ path: `${shots}/T3a-5_05_閲覧の人.png` })
  }
  await done(ume, mio)
})

test('a public link shows the board read only, without joining the room', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  await openBoard(ume, id)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 410, y: 350 })
  await focusCanvas(ume.page)
  await ume.page.keyboard.press('t')
  await ume.page.mouse.click(600, 300)
  await ume.page.keyboard.type('公開の文字')
  await ume.page.keyboard.press('Escape')
  await expect.poll(() => live(ume).length).toBe(2)

  const info = await api<{ metaRev: number }>(ume.page, 'GET', `/api/artifacts/${id}`)
  const created = await api<{ url?: string }>(ume.page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: info.json.metaRev,
    subject: { type: 'link' },
    role: 'viewer',
    version: 'current',
  })
  expect(created.status, JSON.stringify(created.json)).toBeLessThan(300)
  const url = created.json.url!
  expect(url).toMatch(/\/s#[A-Za-z0-9_-]{43}$/) // 新しい形（T2b-8）

  const anonContext = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 860 } })
  const anon = await anonContext.newPage()
  const problems: string[] = []
  const external: string[] = []
  let sockets = 0
  anon.on('pageerror', (e) => problems.push(String(e)))
  anon.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  anon.on('request', (r) => {
    const u = new URL(r.url())
    if (u.protocol.startsWith('http') && u.host !== new URL(REAL).host) external.push(r.url())
  })
  anon.on('websocket', () => sockets++)
  await anon.goto(url.replace(/^https?:\/\/[^/]+/, REAL))
  const board = anon.getByRole('region', { name: 'ボード（読むだけ）' })
  await expect(board.locator('canvas.excalidraw__canvas.static')).toBeVisible({ timeout: 20_000 })
  // 読むだけ: 道具の帯が無い。
  await expect(anon.getByRole('radio', { name: /矩形/ })).toHaveCount(0)
  await expect(anon.getByRole('toolbar', { name: 'ボードの道具' })).toHaveCount(0)
  // 何か描かれている（中身に合わせて表示を寄せるので、位置ではなく、濃い点があるかで見る）。
  await expect.poll(() => inkCount(anon, '[data-public-board]')).toBeGreaterThan(50)
  expect(sockets).toBe(0)
  if (shots) await anon.screenshot({ path: `${shots}/T3a-5_06_公開リンク.png` })
  expect(external).toEqual([])
  expect(problems).toEqual([])
  await anonContext.close()
  await done(ume)
})

test('R7: opening a board from a document by moving inside the app still draws (CSP is read once, with the first page)', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const boardId = await createBoard(ume.page, '画面の中の移動のボード')
  const doc = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title: '移動の前の文書' })
  expect(doc.status).toBe(201)
  await ume.page.goto(`${REAL}/d/${doc.json.id}`)
  await expect(ume.page.getByRole('textbox', { name: '本文' })).toBeVisible()
  // 印を置いて、ページを読み直していないことを見る。
  await ume.page.evaluate(() => {
    ;(window as unknown as { __sameDocument: boolean }).__sameDocument = true
  })
  await ume.page.getByRole('link', { name: '一覧に戻る' }).click()
  await ume.page
    .getByRole('link', { name: /画面の中の移動のボード/ })
    .first()
    .click()
  await expect(ume.page).toHaveURL(new RegExp(`/b/${boardId}`))
  await waitCanvas(ume.page)
  expect(await ume.page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument)).toBe(true)
  await drawRect(ume.page, { x: 250, y: 250 }, { x: 350, y: 330 })
  await expect.poll(() => live(ume).length).toBe(1)
  await done(ume)
})

test('the board parts load only when a board opens; bundle size and start-up time are recorded', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createBoard(ume.page)
  const loaded: { url: string; bytes: number }[] = []
  ume.page.on('response', async (res) => {
    const u = new URL(res.url())
    if (!u.pathname.startsWith('/assets/')) return
    const body = await res.body().catch(() => null)
    loaded.push({ url: u.pathname, bytes: body?.byteLength ?? 0 })
  })
  // 一覧と文書では、描く部品の束を読まない。
  await ume.page.goto(`${REAL}/`)
  await expect(ume.page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  const doc = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', { kind: 'doc', title: '束の試し' })
  await ume.page.goto(`${REAL}/d/${doc.json.id}`)
  await expect(ume.page.getByRole('textbox', { name: '本文' })).toBeVisible()
  expect(loaded.filter((l) => /\/assets\/(canvas|public-view|excalidraw)-/.test(l.url))).toEqual([])
  const before = loaded.length
  // ボードを開く（ページを読み込むところから、描く部品が出て部屋とそろうまで）。
  const start = Date.now()
  await ume.page.goto(`${REAL}/b/${id}`)
  await waitCanvas(ume.page)
  const ms = Date.now() - start
  const board = loaded.slice(before)
  expect(board.filter((l) => /\/assets\/excalidraw-.*\.js$/.test(l.url)).length).toBe(1)
  const total = (list: typeof loaded, re: RegExp) => list.filter((l) => re.test(l.url)).reduce((n, l) => n + l.bytes, 0)
  const report = {
    startMs: ms,
    excalidrawJs: total(board, /\/assets\/excalidraw-.*\.js$/),
    canvasJs: total(board, /\/assets\/canvas-.*\.js$/),
    boardCss: total(board, /\.css$/),
    allJsOnBoardOpen: total(board, /\.js$/),
    locales: board.filter((l) => /\/assets\/[a-z]{2}-[A-Z]{2}-/.test(l.url)).map((l) => l.url),
  }
  test.info().annotations.push({ type: 'board bundle', description: JSON.stringify(report) })
  console.log(`board bundle: ${JSON.stringify(report)}`)
  // 書き出し用の大きな部品（書体の切り出し。wasm）は、開いただけでは読まない。
  expect(board.filter((l) => /chunk-EIO257PC|subset-/.test(l.url))).toEqual([])
  await done(ume)
})
