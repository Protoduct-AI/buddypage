// TJ-9b: HTML のスライドの、直している間の枠とキー（SPEC_slides_ext_v03 の 6.2・8.5・9.4・10.2 の TJ-9b の行）。本物の
// Worker・部屋・中身の Worker の枠で（slides-inplace-real.spec.ts と同じ組み立て）。
//   - キーボードだけ: 項目を足す（Enter）・消す（空の項目で Backspace）・下げる（Tab）・上げる（Shift+Tab）、段落を割る
//     （Enter）、改行（Shift+Enter）、セルを Tab で移る、Ctrl/⌘+B で太字と外す、空の項目・空のセルに日本語、Esc → Tab で外へ。
//   - 最初の確かめ 1・2（10.2）: 空の区間の最初の字と日本語が、その区間の節に入る。構造のキーから描き直し・text_start
//     までの時間と、その間に打った字が落ちない。
//   - 2つの画面: 同じ項目を両方で下げる（R1、1つにまとめる）。空の項目を消す ∥ その項目に打つ（R4、消すのをやめる）。
//   - 枠の守り: CSP の違反 0、外への通信 0、画面のエラー 0
import { type Browser, type BrowserContext, expect, type Frame, type Page, test } from '@playwright/test'
import { CONVERT } from './fixtures/ports'

test.use({ locale: 'ja-JP' })

const OWNER = { email: 'ume@local.invalid', name: 'うめ' }

interface Side {
  context: BrowserContext
  page: Page
  problems: string[]
  outside: string[]
}

async function signIn(browser: Browser): Promise<Side> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  // HTML の欄は既定で隠れる。この回では開いておく（欄を使うテストのため）。
  await context.addInitScript(() => {
    // 子の枠（sandbox、オリジン無し）では localStorage を読めない。上の画面だけで入れる。
    if (window !== window.top) return
    localStorage.setItem('bp.slides.showSource', '1')
  })
  const page = await context.newPage()
  const problems: string[] = []
  const outside: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    const text = msg.text()
    if (/Content[- ]Security[- ]Policy|Content-Security-Policy/i.test(text)) problems.push(text)
    if (msg.type() !== 'error' || /status of (403|404|409)\b/.test(text)) return
    if (/downloadable font: download failed .* status=2152398850 /.test(text)) return
    problems.push(text)
  })
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') outside.push(req.url())
  })
  await page.goto(
    `${CONVERT}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems, outside }
}

const rail = (page: Page) => page.getByRole('listbox', { name: 'スライドの並び' })
const option = (page: Page, n: number) =>
  rail(page)
    .getByRole('option')
    .nth(n - 1)
const source = (page: Page, n: number) => page.getByRole('textbox', { name: `スライド ${n} の HTML` })
const stageView = (page: Page) => page.getByTestId('slides-html-stage').getByTestId('slide-html')
const layer = (page: Page) => page.getByTestId('slide-adjust')
const selBox = (page: Page) => page.getByTestId('slide-adjust-box')
const name = (page: Page) => page.getByTestId('slide-adjust-name')
const keySay = (page: Page) => page.getByTestId('slide-adjust-key-say')
const structNote = (page: Page) => page.getByTestId('slide-adjust-struct')

/** 舞台の今のスライドの枠（退いた絵と並びの枠は拾わない）。 */
async function stageFrame(page: Page): Promise<Frame | null> {
  return (
    (await (
      await page.locator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe').elementHandle()
    )?.contentFrame()) ?? null
  )
}
const frame = (page: Page) => page.frameLocator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe')
const editing = (page: Page) => expect(layer(page)).toHaveAttribute('data-editing', 'true')

async function shown(page: Page) {
  await expect(stageView(page)).toHaveAttribute('data-phase', 'shown', { timeout: 15_000 })
}

/** 試しのデッキを作り、2枚めに HTML のスライドを足して `src` を入れる。 */
async function makeDeck(page: Page, src: string, wait: string): Promise<string> {
  const created = await page.evaluate(async () => {
    const res = await fetch('/api/slides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '【試し】枠とキー', slides: [{ layout: 'title', slots: { title: '表紙' } }] }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  })
  expect(created.status).toBe(201)
  await openDeck(page, created.json.id)
  await page.getByRole('button', { name: 'スライドを足す' }).click()
  const items = page.getByRole('menuitem')
  await expect(items.last()).toHaveText('HTML')
  await items.last().click()
  await expect(page.getByRole('menu')).toHaveCount(0)
  await shown(page)
  await source(page, 2).fill(src)
  await expect(frame(page).locator('body')).toContainText(wait, { timeout: 15_000 })
  await shown(page)
  return created.json.id
}

async function openDeck(page: Page, id: string, n = 1) {
  await page.goto(`${CONVERT}/l/${id}`)
  await expect(rail(page)).toBeVisible({ timeout: 20_000 })
  await option(page, n).click()
}

/** 箱が来るまで待って、Tab で `nth` 番めの一番外の要素を選ぶ（キーボードだけ）。 */
async function selectTop(page: Page, nth = 1) {
  await expect
    .poll(async () => {
      await layer(page).focus()
      if ((await layer(page).getAttribute('data-selected')) !== null) await page.keyboard.press('Escape')
      await page.keyboard.press('Tab')
      return selBox(page).count()
    })
    .toBe(1)
  for (let i = 1; i < nth; i++) await page.keyboard.press('Tab')
}

/** 選んだ要素から Enter で子へ降りて、直し始めるまで（キーボードだけ）。 */
async function enterEdit(page: Page) {
  for (let i = 0; i < 6; i++) {
    if ((await layer(page).getAttribute('data-editing')) === 'true') return
    await page.keyboard.press('Enter')
    await page.waitForTimeout(50)
  }
  await editing(page)
}

/** 一番外の要素の、`n` 番めの子を選んで、F2 で直し始める（キーボードだけ）。 */
async function editChild(page: Page, n: number) {
  await selectTop(page)
  await page.keyboard.press('Enter')
  for (let i = 1; i < n; i++) await page.keyboard.press('Tab')
  if ((await layer(page).getAttribute('data-editing')) !== 'true') await page.keyboard.press('F2')
  await editing(page)
}

/** 一番外の要素の中を Tab でたどり、`want` の文字の要素を F2 で直し始める（キーボードだけ）。 */
async function editWhere(page: Page, want: string) {
  await selectTop(page)
  await page.keyboard.press('Enter')
  const isEditing = async () => (await layer(page).getAttribute('data-editing')) === 'true'
  const focused = () =>
    frame(page)
      .locator('[contenteditable]:focus')
      .evaluate((el) => el.textContent, undefined, { timeout: 500 })
      .catch(() => null)
  for (let i = 0; i < 12; i++) {
    if (!(await isEditing())) {
      await page.keyboard.press('F2')
      // 打てない要素では編集に入らない。入る時は、枠がフォーカスを持つまで待つ（重い時は遅れる）。
      await expect
        .poll(async () => (await isEditing()) && (await focused()) !== null, { timeout: 2_000 })
        .toBe(true)
        .catch(() => undefined)
    }
    if (await isEditing()) {
      if ((await focused()) === want) return
      await page.keyboard.press('Escape')
      await expect.poll(isEditing).toBe(false)
    }
    await page.keyboard.press('Tab')
  }
  throw new Error(`「${want}」の要素に届かない`)
}

/** 直している要素の、打った位置を末尾へ（End。枠の中のキー）。 */
// macOS の Firefox では Home・End が行の頭・末へ動かない（ページを送る）。⌘+←・→ を使う。
const MAC = process.platform === 'darwin'
async function toEnd(page: Page) {
  await page.keyboard.press(MAC ? 'Meta+ArrowRight' : 'End')
}
async function toStart(page: Page) {
  await page.keyboard.press(MAC ? 'Meta+ArrowLeft' : 'Home')
}

/**
 * 日本語の変換（Chromium は CDP の Input.imeSetComposition を枠の target へ。本物の日本語入力ではない。枠は別のプロセスなので、
 * 画面の target へ送ると届かない）。Firefox は変換を送れないので、確定した文字だけを入れる。
 */
async function ime(side: Side, browserName: string, steps: string[], text: string) {
  const page = side.page
  if (browserName !== 'chromium') {
    await page.keyboard.insertText(text)
    return
  }
  const fr = await stageFrame(page)
  if (!fr) throw new Error('no frame')
  const cdp = await side.context.newCDPSession(fr)
  for (const r of steps) {
    await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await page.waitForTimeout(60)
  }
  await cdp.send('Input.insertText', { text })
  await cdp.detach()
}

function check(side: Side) {
  expect(side.problems).toEqual([])
  expect(side.outside).toEqual([])
}

const LIST = '<ul><li>one</li><li>two</li></ul>'

test('キーボードだけで、項目を足す・消す・下げる・上げる。空の項目の最初の字と日本語がその項目に入り、取り消しで戻る', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, LIST, 'two')

  await selectTop(page)
  await enterEdit(page)
  await toEnd(page)

  // Enter で項目を足す（本体が書いて、描き直し、新しい項目の空の区間から打ち続ける）。
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li></li><li>two</li></ul>')
  await editing(page)
  // 最初の確かめ 1: 空の区間の最初の字が、その項目に入る。
  await page.keyboard.type('x')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>x</li><li>two</li></ul>')
  await page.keyboard.press('Backspace')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li></li><li>two</li></ul>')

  // 空の項目に日本語（Chromium は CDP の変換。Firefox は確定した文字だけを入れる）。
  await ime(owner, browserName, ['に', 'にほ', 'にほんご'], '日本語')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>日本語</li><li>two</li></ul>')

  // Tab で下げる・Shift+Tab で上げる。
  await page.keyboard.press('Tab')
  await expect(source(page, 2)).toHaveValue('<ul><li>one<ul><li>日本語</li></ul></li><li>two</li></ul>')
  await page.keyboard.type('!')
  await expect(source(page, 2)).toHaveValue('<ul><li>one<ul><li>日本語!</li></ul></li><li>two</li></ul>')
  await page.keyboard.press('Shift+Tab')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>日本語!</li><li>two</li></ul>')

  // 最初の項目で Tab: 前に項目が無いので下げられない（読み上げの知らせ）。
  await page.keyboard.press('Escape')
  await selectTop(page)
  await enterEdit(page)
  await toStart(page)
  await page.keyboard.press('Tab')
  await expect(keySay(page)).toContainText('前に項目が無いので、下げられません')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>日本語!</li><li>two</li></ul>')
  // 下げられなかった後も、そのまま打てる。
  await page.keyboard.type('>')
  await expect(source(page, 2)).toHaveValue('<ul><li>>one</li><li>日本語!</li><li>two</li></ul>')
  await page.keyboard.press('Backspace')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>日本語!</li><li>two</li></ul>')

  // 空にした項目で Backspace: 項目を消して、前の項目の末尾へ。
  await toEnd(page)
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li></li><li>日本語!</li><li>two</li></ul>')
  await page.keyboard.press('Backspace')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>日本語!</li><li>two</li></ul>')
  await page.keyboard.type('1')
  await expect(source(page, 2)).toHaveValue('<ul><li>one1</li><li>日本語!</li><li>two</li></ul>')

  // 取り消し（枠の中のキー）: 新しい方から1つずつ戻す。
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>日本語!</li><li>two</li></ul>')
  await layer(page).focus()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li></li><li>日本語!</li><li>two</li></ul>')

  // Esc → Tab で外へ: 直すのを終えてから Tab は、次の要素を選ぶ（字の Tab ではない）。
  await layer(page).focus()
  await page.keyboard.press('Escape')
  await expect(selBox(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(option(page, 2)).toBeFocused()
  check(owner)
  await owner.context.close()
})

test('キーボードだけで、段落を割る・改行・セルを Tab で移る・空のセルに日本語・Ctrl/⌘+B で太字と外す', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  const SRC = '<p>Hello world</p>\n<table><tr><td>a</td><td></td></tr><tr><td>c</td><td>d</td></tr></table>'
  await makeDeck(page, SRC, 'Hello')
  const tbl = SRC.slice(SRC.indexOf('\n'))

  // 段落を割る（Enter）と、改行（Shift+Enter）。
  await selectTop(page)
  await enterEdit(page)
  await toStart(page)
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(source(page, 2)).toHaveValue(`<p>Hello</p><p> world</p>${tbl}`)
  await editing(page)
  await page.keyboard.type('X')
  await expect(source(page, 2)).toHaveValue(`<p>Hello</p><p>X world</p>${tbl}`)
  await page.keyboard.press('Shift+Enter')
  await expect(source(page, 2)).toHaveValue(`<p>Hello</p><p>X<br> world</p>${tbl}`)
  await page.keyboard.type('Y')
  await expect(source(page, 2)).toHaveValue(`<p>Hello</p><p>X<br>Y world</p>${tbl}`)

  // Ctrl/⌘+B: 選んでいないと付けない（知らせ）。選んで押すと太字、もう一度で外す。
  await page.keyboard.press('ControlOrMeta+b')
  await expect(keySay(page)).toContainText('文字を選んでから押してください')
  await page.keyboard.press(MAC ? 'Meta+Shift+ArrowRight' : 'Shift+End')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(source(page, 2)).toHaveValue(`<p>Hello</p><p>X<br>Y<strong> world</strong></p>${tbl}`)
  await editing(page)
  await page.keyboard.press(MAC ? 'Meta+Shift+ArrowRight' : 'Shift+End')
  await page.keyboard.press(MAC ? 'Meta+Shift+ArrowLeft' : 'Shift+Home')
  const v = await source(page, 2).inputValue()
  // 選びが描き直しで残らないブラウザーもある。選び直して外す。
  if (v.includes('<strong>')) {
    await toEnd(page)
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+b')
    await expect(source(page, 2)).toHaveValue(`<p>Hello</p><p>X<br>Y world</p>${tbl}`)
  }

  // セルを Tab で移る。空のセルに日本語。最後のセルで Tab は何もしない。Shift+Tab で前へ。
  await page.keyboard.press('Escape')
  await selectTop(page, 3)
  await enterEdit(page)
  await toEnd(page)
  await page.keyboard.type('1')
  await expect(source(page, 2)).toHaveValue(
    `<p>Hello</p><p>X<br>Y world</p>\n<table><tr><td>a1</td><td></td></tr><tr><td>c</td><td>d</td></tr></table>`,
  )
  await page.keyboard.press('Tab')
  await ime(owner, browserName, ['あ', 'あい'], '愛')
  await expect(source(page, 2)).toHaveValue(
    `<p>Hello</p><p>X<br>Y world</p>\n<table><tr><td>a1</td><td>愛</td></tr><tr><td>c</td><td>d</td></tr></table>`,
  )
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  // 移った先のセルでは、カーソルは頭（ソースは変えない）。
  await toEnd(page)
  await page.keyboard.type('2')
  await expect(source(page, 2)).toHaveValue(
    `<p>Hello</p><p>X<br>Y world</p>\n<table><tr><td>a1</td><td>愛</td></tr><tr><td>c</td><td>d2</td></tr></table>`,
  )
  await page.keyboard.press('Tab')
  await page.keyboard.type('3')
  await expect(source(page, 2)).toHaveValue(
    `<p>Hello</p><p>X<br>Y world</p>\n<table><tr><td>a1</td><td>愛</td></tr><tr><td>c</td><td>d23</td></tr></table>`,
  )
  await page.keyboard.press('Shift+Tab')
  await toEnd(page)
  await page.keyboard.type('4')
  await expect(source(page, 2)).toHaveValue(
    `<p>Hello</p><p>X<br>Y world</p>\n<table><tr><td>a1</td><td>愛</td></tr><tr><td>c4</td><td>d23</td></tr></table>`,
  )
  await page.keyboard.press('Escape')
  await expect(layer(page)).not.toHaveAttribute('data-editing', 'true')
  check(owner)
  await owner.context.close()
})

test('最初の確かめ 2: 構造のキーから描き直し・text_start までの時間と、その間に打った字が落ちない', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, LIST, 'two')
  await selectTop(page)
  await enterEdit(page)
  await toEnd(page)

  // 枠の中で、キーを押した時と text_start が届いた時を測る（同じ時計）。
  const fr = await stageFrame(page)
  if (!fr) throw new Error('no frame')
  await fr.evaluate(() => {
    const w = window as unknown as { __tj9b: { key: number[]; start: number[] } }
    w.__tj9b = { key: [], start: [] }
    document.addEventListener('keydown', (e) => e.key === 'Enter' && w.__tj9b.key.push(performance.now()), true)
    window.addEventListener('message', (e) => {
      const d = e.data as { type?: string } | null
      if (d && d.type === 'text_start') w.__tj9b.start.push(performance.now())
    })
  })
  // Enter の直後に間を置かずに打つ（描き直しの前に届く字）。
  await page.keyboard.press('Enter')
  await page.keyboard.type('abc')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>abc</li><li>two</li></ul>')
  const t = await fr.evaluate(() => (window as unknown as { __tj9b: { key: number[]; start: number[] } }).__tj9b)
  expect(t.key.length).toBe(1)
  expect(t.start.length).toBeGreaterThanOrEqual(1)
  const ms = Math.round(t.start[0]! - t.key[0]!)
  console.log(`TJ9B-TIMING ${browserName} enter→text_start ${ms}ms`)

  // 日本語の変換の途中で構造のキーは押せない（変換中の Enter は確定）。確定の直後の Enter と、その後の変換。
  // Enter の直後に間を置かずに変換を始める（描き直しの前に始まる変換）。
  await page.keyboard.press('Enter')
  // Firefox の insertText はキーを伴わない。描き直しの間は打てる要素が無い（フォーカスは body）ので、入る所ができてから入れる
  // （本物の変換が描き直しの間に始まった時は未確認。報告に書く）。
  if (browserName !== 'chromium')
    await expect.poll(() => frame(page).locator('[contenteditable]:focus').count()).toBe(1)
  await ime(owner, browserName, ['か', 'かな'], '仮名')
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>abc</li><li>仮名</li><li>two</li></ul>')
  check(owner)
  await owner.context.close()
})

test('2つの画面: 同じ項目を両方で下げると1つにまとめ、空の項目を消す ∥ その項目に打つと消すのをやめる', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(240_000)
  const a = await signIn(browser)
  const id = await makeDeck(a.page, '<ul><li>a</li><li>b</li><li></li></ul>', 'b')
  const b = await signIn(browser)
  await openDeck(b.page, id, 2)
  await expect(source(b.page, 2)).toHaveValue('<ul><li>a</li><li>b</li><li></li></ul>')
  await shown(b.page)

  // R1: 両方の画面で「b」の項目を直し始め、ほぼ同時に Tab。
  for (const s of [a, b]) {
    await editChild(s.page, 2)
    await toEnd(s.page)
  }
  await Promise.all([a.page.keyboard.press('Tab'), b.page.keyboard.press('Tab')])
  for (const s of [a, b]) {
    await expect(source(s.page, 2)).toHaveValue('<ul><li>a<ul><li>b</li></ul></li><li></li></ul>', { timeout: 10_000 })
  }

  // R4 は、b を一度つながらなくして作る。Firefox の setOffline は開いている WebSocket を切らない（字が先に届く）ので、
  // Chromium だけで見る（順は単体テスト struct-keys.test.ts でも見る）。
  if (browserName !== 'chromium') {
    check(a)
    check(b)
    await b.context.close()
    await a.context.close()
    return
  }
  // R4: a が空の項目を消す ∥ b がその項目に打つ（互いに届く前に。b を一度つながらなくして作る）。a が消すのを取り消し、
  // 字は戻った項目の中に入る。
  for (const s of [a, b]) {
    await s.page.keyboard.press('Escape')
    await editWhere(s.page, '')
  }
  await b.context.setOffline(true)
  await b.page.keyboard.type('z')
  await expect(source(b.page, 2)).toHaveValue('<ul><li>a<ul><li>b</li></ul></li><li>z</li></ul>')
  await a.page.keyboard.press('Backspace')
  await expect(source(a.page, 2)).toHaveValue('<ul><li>a<ul><li>b</li></ul></li></ul>')
  await b.context.setOffline(false)
  for (const s of [a, b]) {
    await expect(source(s.page, 2)).toHaveValue('<ul><li>a<ul><li>b</li></ul></li><li>z</li></ul>', { timeout: 20_000 })
  }
  await expect(structNote(a.page)).toHaveAttribute('data-reason', 'keptRemove')
  await expect(structNote(a.page)).toContainText('ほかの人が書いていたので、消すのをやめました')
  await expect(structNote(b.page)).toHaveCount(0)
  check(a)
  check(b)
  void name
  await b.context.close()
  await a.context.close()
})

// 最初の確かめ 1（10.2。仕様 8.5 の 3 の決め A）: 空の区間に日本語。Chromium は変換の字を印の前に入れる。
const EMPTY = '<h1>Hello</h1>\n<ul><li>one</li><li></li></ul>\n<table><tr><td>a</td><td></td></tr></table>'

test('最初の確かめ 1: 空の項目・空のセル・全部消した見出しに日本語が入り、続けた変換と英字の順が合う（Chromium の CDP の変換）', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP の変換は Chromium だけ（Firefox は、下のまねた変換と、手で1回）')
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, EMPTY, 'Hello')
  const now = () => source(page, 2).inputValue()

  // 空の項目: 変換を2回続ける → 変換 → 英字 → 変換。
  await editWhere(page, '')
  await ime(owner, browserName, ['に', 'にほ'], '日本')
  await ime(owner, browserName, ['ご'], '語')
  await page.keyboard.type('x')
  await ime(owner, browserName, ['か', 'かな'], '仮名')
  await expect.poll(now).toContain('<li>日本語x仮名</li>')
  await expect(frame(page).locator('li').nth(1)).toHaveText('日本語x仮名')
  await page.keyboard.press('Escape')

  // 空のセル（「a」のセルから Tab で移る）。
  await editWhere(page, 'a')
  await page.keyboard.press('Tab')
  await ime(owner, browserName, ['あ', 'あい'], '愛')
  await expect.poll(now).toContain('<td>愛</td></tr>')
  await page.keyboard.press('Escape')

  // 全部消した見出し。
  await selectTop(page, 1)
  await enterEdit(page)
  await toEnd(page)
  await page.keyboard.press(MAC ? 'Meta+Shift+ArrowLeft' : 'Shift+Home')
  await page.keyboard.press('Backspace')
  await expect.poll(now).toContain('<h1></h1>')
  await ime(owner, browserName, ['み', 'みだ'], '見出')
  await page.keyboard.type('!')
  await expect.poll(now).toContain('<h1>見出!</h1>')
  await expect(frame(page).locator('h1')).toHaveText('見出!')
  await page.keyboard.press('Escape')
  await expect(source(page, 2)).toHaveValue(
    '<h1>見出!</h1>\n<ul><li>one</li><li>日本語x仮名</li></ul>\n<table><tr><td>a</td><td>愛</td></tr></table>',
  )
  check(owner)
  await owner.context.close()
})

test('最初の確かめ 1 (c): まねた変換で、字を印の前・後ろのどちらに入れても、送る文字と落ち着いた DOM が同じ', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, '<ul><li>one</li><li></li><li></li></ul>', 'one')
  const fr = await stageFrame(page)
  if (!fr) throw new Error('no frame')
  for (const [nth, side, text] of [
    [1, 'before', '前'],
    [2, 'after', '後'],
  ] as const) {
    await selectTop(page)
    await page.keyboard.press('Enter')
    for (let i = 0; i < nth; i++) await page.keyboard.press('Tab')
    await page.keyboard.press('F2')
    await editing(page)
    // compositionstart → 印の前（または後ろ）に文字の節 → input → compositionend（エンジンの代わり）。
    await fr.evaluate(
      ([n, where, t]) => {
        const li = document.querySelectorAll('li')[n] as HTMLElement
        const mark = Array.from(li.childNodes).find((c) => c.nodeType === Node.COMMENT_NODE) as Comment
        li.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        const node = document.createTextNode(t)
        if (where === 'before') mark.before(node)
        else mark.after(node)
        getSelection()?.collapse(node, t.length)
        li.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: t }))
        li.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: t }))
      },
      [nth, side, text] as const,
    )
    await expect.poll(() => source(page, 2).inputValue()).toContain(`<li>${text}</li>`)
    // 落ち着いた後: 字は印の後ろの1つの節。続けて打つ字は後ろに付く。
    const dom = await fr.evaluate((n) => {
      const li = document.querySelectorAll('li')[n] as HTMLElement
      return Array.from(li.childNodes).map((c) => (c.nodeType === Node.COMMENT_NODE ? '#' : ((c as Text).data ?? '?')))
    }, nth)
    expect(dom).toEqual(['#', text])
    await page.keyboard.type('z')
    await expect.poll(() => source(page, 2).inputValue()).toContain(`<li>${text}z</li>`)
    await page.keyboard.press('Escape')
  }
  await expect(source(page, 2)).toHaveValue('<ul><li>one</li><li>前z</li><li>後z</li></ul>')
  check(owner)
  await owner.context.close()
})
