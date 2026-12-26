// TJ-9d: 打ちながらの書式と、書式を残した貼り付け（SPEC_slides_ext_v03 の 6.2・8.5 の 10・11・9.2 の J18・J19・10.2 の
// TJ-9d の行）。本物の Worker・部屋・中身の Worker の枠で（slides-struct-keys-real.spec.ts と同じ組み立て）。
//   - キーボードだけ: `- `・`1. `・`**字**`・`*字*`・`` `字` ``・URL と空白で変わる。直後の Backspace と Ctrl/⌘+Z で戻る。
//     変わった後に打った字は印の外。当たらない時に打った字が1字も落ちない。
//   - 最初の確かめ 1: 閉じタグの後ろの空の区間に日本語（Chromium は CDP の変換。Firefox はまねた変換）。確定の直後の `**`。
//   - 最初の確かめ 2: 型の欄（Tiptap）と、URL と空白・`[文字](URL)`・項目の中の `- `・`2. `・貼った文字の `**` を比べる。
//   - 貼り付け: 段落・項目・見出し・セル（8.5 の 11 の①〜④）、文字だけの複数行、上限越え、うその `paste`（J18）、
//     外の画像・`<link>`・`@import` を含む HTML で外への通信 0（J19）。
//   - 2つの画面: f3・f4（10.6）。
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
const structNote = (page: Page) => page.getByTestId('slide-adjust-struct')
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
      body: JSON.stringify({
        title: '【試し】書式と貼り付け',
        slides: [{ layout: 'title', slots: { title: '表紙' } }],
      }),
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
      // 子を選んでいる時の Esc は親へ上がるだけなので、選びが無くなるまで押す。
      for (let i = 0; i < 6 && (await layer(page).getAttribute('data-selected')) !== null; i++)
        await page.keyboard.press('Escape')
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

/** `nth` 番めの一番外の要素を直し始めて、打つ位置を頭へ（キーボードだけ）。 */
async function editTop(page: Page, nth: number) {
  if ((await layer(page).getAttribute('data-editing')) === 'true') {
    await layer(page).focus()
    await page.keyboard.press('Escape')
  }
  await selectTop(page, nth)
  await enterEdit(page)
  await expect.poll(() => frame(page).locator('[contenteditable]:focus').count()).toBe(1)
  await toStart(page)
}

// macOS の Firefox では Home・End が行の頭・末へ動かない（ページを送る）。⌘+←・→ を使う。
const MAC = process.platform === 'darwin'
async function toEnd(page: Page) {
  await page.keyboard.press(MAC ? 'Meta+ArrowRight' : 'End')
}
async function toStart(page: Page) {
  await page.keyboard.press(MAC ? 'Meta+ArrowLeft' : 'Home')
}

/** 一番外の要素を頭から順に直し始めて、打つ所の文字が `want` の所で止まる（キーボードだけ）。 */
async function editText(page: Page, want: string) {
  for (let n = 1; n <= 8; n++) {
    await editTop(page, n)
    const got = await frame(page)
      .locator('[contenteditable]:focus')
      .evaluate((el) => el.textContent)
    if (got === want) return
  }
  throw new Error(`「${want}」の要素に届かない`)
}

/** 舞台の今のスライドの枠（退いた絵と並びの枠は拾わない）。 */
async function slideFrame(page: Page): Promise<Frame> {
  const fr = await (
    await page.locator('[data-testid="slides-html-stage"] [data-testid="slide-html"] iframe').elementHandle()
  )?.contentFrame()
  if (!fr) throw new Error('no frame')
  return fr
}

/** 日本語の変換（Chromium は CDP の Input.imeSetComposition を枠の target へ）。 */
async function ime(side: Side, steps: string[], text: string) {
  const cdp = await side.context.newCDPSession(await slideFrame(side.page))
  for (const r of steps) {
    await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
    await side.page.waitForTimeout(60)
  }
  await cdp.send('Input.insertText', { text })
  await cdp.detach()
}

/**
 * 枠の中の、直している要素に貼る（作り物の ClipboardEvent。Firefox は作った時に `clipboardData` が渡らないので、
 * 同じ DataTransfer を欄に置く。枠の読み手は `e.clipboardData` を読むだけ）。
 */
async function paste(page: Page, html: string | null, plain: string) {
  await (await slideFrame(page)).evaluate(
    ([h, p]) => {
      const dt = new DataTransfer()
      if (h !== null) dt.setData('text/html', h)
      dt.setData('text/plain', p)
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      if (ev.clipboardData?.getData('text/plain') !== p) Object.defineProperty(ev, 'clipboardData', { value: dt })
      const el = document.querySelector('[contenteditable]:focus') ?? document.activeElement
      el?.dispatchEvent(ev)
    },
    [html, plain] as const,
  )
}

function check(side: Side) {
  expect(side.problems).toEqual([])
  expect(side.outside).toEqual([])
}

test('キーボードだけで、`- `・`1. ` でリストに変わり、直後の Backspace と Ctrl/⌘+Z で戻る。項目の中の `- ` は変えない', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, '<p>Hello</p>\n<p>World</p>', 'World')
  const rest = '\n<p>World</p>'

  await editTop(page, 1)
  await page.keyboard.type('- ')
  await expect(source(page, 2)).toHaveValue(`<ul><li>Hello</li></ul>${rest}`)
  await editing(page)
  // 変わった直後の Backspace は取り消し（打ったままの字に戻り、カーソルは `- ` の後ろ）。
  await page.keyboard.press('Backspace')
  await expect(source(page, 2)).toHaveValue(`<p>- Hello</p>${rest}`)
  await page.keyboard.type('X')
  await expect(source(page, 2)).toHaveValue(`<p>- XHello</p>${rest}`)
  // 打った後の Backspace は、ふつうに1字消す。
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  await expect(source(page, 2)).toHaveValue(`<p>-Hello</p>${rest}`)
  // もう一度変えて、Ctrl/⌘+Z で戻す。
  await page.keyboard.type(' ')
  await expect(source(page, 2)).toHaveValue(`<ul><li>Hello</li></ul>${rest}`)
  await editing(page)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(source(page, 2)).toHaveValue(`<p>- Hello</p>${rest}`)
  await page.keyboard.type('Y')
  await expect(source(page, 2)).toHaveValue(`<p>- YHello</p>${rest}`)

  // `1. ` は番号のリスト。続けて打った字は項目の中。
  await editTop(page, 2)
  await page.keyboard.type('1. Z')
  await expect(source(page, 2)).toHaveValue('<p>- YHello</p>\n<ol><li>ZWorld</li></ol>')
  // 項目の中の `- ` は変えない（型の欄との小さな差。8.5 の 10 の「作らない物」）。打った字は落ちない。
  await toStart(page)
  await page.keyboard.type('- q')
  await expect(source(page, 2)).toHaveValue('<p>- YHello</p>\n<ol><li>- qZWorld</li></ol>')
  await layer(page).focus()
  await page.keyboard.press('Escape')
  check(owner)
  await owner.context.close()
})

test('キーボードだけで、`**字**`・`*字*`・`` `字` ``・URL と空白で変わり、後に打つ字は印の外。当たらない字は落ちない', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, '<p>Hello</p>', 'Hello')
  await editTop(page, 1)
  await toEnd(page)

  await page.keyboard.type(' **bold**x')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>bold</strong>x</p>')
  await page.keyboard.type(' *it*y')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>bold</strong>x <em>it</em>y</p>')
  await page.keyboard.type(' `co`z')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>bold</strong>x <em>it</em>y <code>co</code>z</p>')
  await page.keyboard.type(' https://ex.com/a q')
  await expect(source(page, 2)).toHaveValue(
    '<p>Hello <strong>bold</strong>x <em>it</em>y <code>co</code>z <a href="https://ex.com/a">https://ex.com/a</a> q</p>',
  )
  const before = await source(page, 2).inputValue()
  // 直後の Backspace で、記号つきの字に戻る。
  await page.keyboard.type(' **u**')
  await expect(source(page, 2)).toHaveValue(before.replace('</p>', ' <strong>u</strong></p>'))
  // 描き直しの後、直す所に戻ってから押す（待ちの間のキーをためない件は、仕様設計への別タスク）。
  await editing(page)
  await expect.poll(() => frame(page).locator('[contenteditable]:focus').count()).toBe(1)
  await page.keyboard.press('Backspace')
  await expect(source(page, 2)).toHaveValue(before.replace('</p>', ' **u**</p>'))
  // 当たらない形を速く打つ（引き金の字のたびに本体が判じる。その間の字は枠がためる）。1字も落ちない。
  const plain = ' a*b c_d_e ** e`f 2*3*4'
  await page.keyboard.type(plain)
  await expect(source(page, 2)).toHaveValue(before.replace('</p>', ` **u**${plain}</p>`))
  await layer(page).focus()
  await page.keyboard.press('Escape')
  check(owner)
  await owner.context.close()
})

test('最初の確かめ 1: 太字に変わった直後の日本語が閉じタグの後ろに入り、確定の直後の `**` でも変わる（Chromium の CDP の変換）', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP の変換は Chromium だけ（Firefox は、下のまねた変換）')
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, '<p>Hello</p>', 'Hello')
  await editTop(page, 1)
  await toEnd(page)
  await page.keyboard.type(' **ab**')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong></p>')
  await editing(page)
  await ime(owner, ['に', 'にほ'], '日本')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong>日本</p>')
  await page.keyboard.type('x')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong>日本x</p>')
  await expect(frame(page).locator('strong')).toHaveText('ab')

  // 確定の直後の `**`（変換で入れた字を、記号で包む）。
  await page.keyboard.type(' **')
  await ime(owner, ['じ'], '字')
  await page.keyboard.type('**')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong>日本x <strong>字</strong></p>')
  await ime(owner, ['こ'], '後')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong>日本x <strong>字</strong>後</p>')
  await layer(page).focus()
  await page.keyboard.press('Escape')
  check(owner)
  await owner.context.close()
})

test('最初の確かめ 1（まねた変換）: 変換の字を太字の中に置かれても、確定の後で閉じタグの後ろの空の区間へ動かす', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, '<p>Hello</p>', 'Hello')
  await editTop(page, 1)
  await toEnd(page)
  await page.keyboard.type(' **ab**')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong></p>')
  await editing(page)
  await expect.poll(() => frame(page).locator('[contenteditable]:focus').count()).toBe(1)
  // compositionstart → エンジンが太字の文字の節の末に字を足す（ブラウザーによっては、こう入る）→ input → compositionend。
  await (await slideFrame(page)).evaluate(() => {
    const strong = document.querySelector('strong') as HTMLElement
    const host = strong.closest('[contenteditable]') as HTMLElement
    host.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    const t = Array.from(strong.childNodes).find((c) => c.nodeType === Node.TEXT_NODE) as Text
    t.data += '日本'
    getSelection()?.collapse(t, t.data.length)
    host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '日本' }))
    host.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
  })
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong>日本</p>')
  await expect(frame(page).locator('strong')).toHaveText('ab')
  await page.keyboard.type('x')
  await expect(source(page, 2)).toHaveValue('<p>Hello <strong>ab</strong>日本x</p>')
  await layer(page).focus()
  await page.keyboard.press('Escape')
  check(owner)
  await owner.context.close()
})

const PASTE_SRC = '<h1>Head</h1>\n<p>Hello world</p>\n<ul><li>ab</li></ul>\n<table><tr><td>cd</td></tr></table>'

test('貼り付け: 段落・項目・見出し・セル（①〜④）、文字だけの複数行、上限越え。取り消しは1歩。外への通信 0（J19）', async ({
  browser,
}) => {
  test.setTimeout(240_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, PASTE_SRC, 'Head')
  const now = () => source(page, 2).inputValue()

  // ① 1つ: 太字とリンクを残す。カーソルは貼った末。
  await editTop(page, 2)
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
  await paste(page, '<meta charset="utf-8"><b>X</b><a href="https://ex.com/">Y</a>', 'XY')
  await expect.poll(now).toContain('<p>Hello<strong>X</strong><a href="https://ex.com/">Y</a> world</p>')
  await editing(page)
  await page.keyboard.type('z')
  await expect.poll(now).toContain('<a href="https://ex.com/">Y</a>z world</p>')
  // ③ 段落の中に3つ（外の画像・<link>・@import を含む。読み手は DOM を作らないので、どれも読みに行かない）。
  await paste(
    page,
    '<link rel="stylesheet" href="https://evil.example/a.css"><style>@import url(https://evil.example/b.css);</style>' +
      '<p>p1<img src="https://evil.example/c.png"></p><p>p2</p><p style="background:url(https://evil.example/d.png)">p3</p>',
    'p1\np2\np3',
  )
  await expect.poll(now).toContain('<a href="https://ex.com/">Y</a>zp1</p><p>p2</p><p>p3 world</p>')
  await expect(structNote(page)).toHaveAttribute('data-reason', 'pasteLossy')
  // 取り消しは1回の貼り付けで1歩。
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(now).toContain('<p>Hello<strong>X</strong><a href="https://ex.com/">Y</a>z world</p>')

  // 文字だけの複数行（③ と同じに段落）。枠の中の取り消しは、直すのを終える（構造のキーの取り消しと同じ）。
  await editTop(page, 2)
  await toEnd(page)
  await paste(page, null, 'l1\n\nl2')
  await expect.poll(now).toContain('z worldl1</p><p>l2</p>')
  // 型の欄・Google ドキュメントの形（`<li><p>…</p></li>`）も、リストのまま入る。取り消すと、元に戻る。
  const beforeList = await now()
  await paste(
    page,
    '<b style="font-weight:normal"><ul><li><p><span>t1</span></p></li><li><p><span style="font-weight:700">t2</span></p></li></ul></b>',
    't1\nt2',
  )
  await expect.poll(now).toContain('<li>t1</li><li><strong>t2</strong></li>')
  // 描き直しが済んで、枠の中で直す所に戻ってから取り消す（待ちの間のキーは本体へ行かない）。
  await editing(page)
  await expect.poll(() => frame(page).locator('[contenteditable]:focus').count()).toBe(1)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(now).toBe(beforeList)

  // ② 項目の中: 項目を割る（上の貼り付けで段落が1つ増えたので、リストは 4 つめ）。
  await editTop(page, 4)
  await page.keyboard.press('ArrowRight')
  await paste(page, '<p>i1</p><p>i2</p>', 'i1\ni2')
  await expect.poll(now).toContain('<ul><li>ai1</li><li>i2b</li></ul>')

  // ④ セル。
  await editText(page, 'cd')
  await toEnd(page)
  await paste(page, '<ul><li>c1</li><li>c2</li></ul>', 'c1\nc2')
  await expect.poll(now).toContain('<td>cdc1<br>c2</td>')

  // ④ 見出し: <br> でつなぐ（上限越えの後に打つ所は、見出しの末）。
  await editTop(page, 1)
  await toEnd(page)
  await paste(page, '<p>h1</p><p><i>h2</i></p>', 'h1\nh2')
  await expect.poll(now).toContain('<h1>Headh1<br><em>h2</em></h1>')
  await expect(structNote(page)).toHaveAttribute('data-reason', 'pasteLossy')

  // 上限越え（ブロック 201）: 入れずに案内。続けて打てる。
  const before = await now()
  await paste(page, null, Array.from({ length: 201 }, (_, i) => `r${i}`).join('\n'))
  await expect(structNote(page)).toHaveAttribute('data-reason', 'pasteOver')
  await expect(structNote(page)).toContainText('貼る物が大きすぎます。分けて貼ってください')
  expect(await now()).toBe(before)
  await page.keyboard.type('!')
  await expect.poll(now).toContain('<h1>Headh1<br><em>h2</em>!</h1>')

  // 印も改行も無い1つの文字は、今までどおり（paste を送らずに、枠が字として入れる）。
  await paste(page, '<span>plain</span>', 'plain')
  await expect.poll(now).toContain('<h1>Headh1<br><em>h2</em>!plain</h1>')
  await layer(page).focus()
  await page.keyboard.press('Escape')
  check(owner)
  await owner.context.close()
})

test('うその paste（J18）: 形の外れた知らせは捨て、ソースは変わらず、続けて打てる', async ({ browser }) => {
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  await makeDeck(page, '<p>Hello</p>', 'Hello')
  // 枠が送る seq を、本体の側で拾う（うその知らせに正しい seq を付けるため）。
  await page.evaluate(() => {
    const w = window as unknown as { __seq: number }
    w.__seq = -1
    window.addEventListener('message', (e) => {
      const d = e.data as { type?: string; seq?: unknown } | null
      if (d && d.type === 'sel' && typeof d.seq === 'number') w.__seq = d.seq
    })
  })
  await editTop(page, 1)
  await toEnd(page)
  await page.keyboard.type('a')
  await expect(source(page, 2)).toHaveValue('<p>Helloa</p>')
  const seq = await page.evaluate(() => (window as unknown as { __seq: number }).__seq)
  expect(seq).toBeGreaterThanOrEqual(0)
  // 枠を乗っ取った人が送る知らせ（印は枠の URL の # の後ろ）。
  await (await slideFrame(page)).evaluate((s) => {
    const nonce = location.hash.slice(1)
    const p = (x: Record<string, unknown>) =>
      parent.postMessage({ type: 'paste', nonce, seq: s, plain: false, lossy: false, over: false, ...x }, '*')
    p({ blocks: [{ k: 'h1', inl: [{ t: 'x' }] }] })
    p({ blocks: [{ k: 'p', inl: [{ t: 'x', s: true }] }] })
    p({ blocks: [{ k: 'p', inl: [{ t: '<img src=x onerror=alert(1)>', a: 'javascript:alert(1)' }] }], html: '<b>' })
    p({ blocks: 'x' })
    p({ blocks: [] })
    p({ blocks: [{ k: 'p', inl: [{ t: 'x' }] }], seq: s + 99 })
    p({ blocks: Array.from({ length: 201 }, () => ({ k: 'p', inl: [{ t: 'x' }] })) })
  }, seq)
  await page.waitForTimeout(500)
  await expect(source(page, 2)).toHaveValue('<p>Helloa</p>')
  await page.keyboard.type('b')
  await expect(source(page, 2)).toHaveValue('<p>Helloab</p>')
  // 形の合った知らせでも、危ないリンクは落とし、タグの形の字は字のまま入る。
  await (await slideFrame(page)).evaluate((s) => {
    parent.postMessage(
      {
        type: 'paste',
        nonce: location.hash.slice(1),
        seq: s,
        plain: false,
        lossy: false,
        over: false,
        blocks: [{ k: 'p', inl: [{ t: '<img src=x>', a: 'javascript:alert(1)' }] }],
      },
      '*',
    )
  }, seq)
  await expect(source(page, 2)).toHaveValue('<p>Helloab&lt;img src=x></p>')
  await expect(structNote(page)).toHaveAttribute('data-reason', 'pasteLossy')
  await layer(page).focus()
  await page.keyboard.press('Escape')
  check(owner)
  await owner.context.close()
})

test('2つの画面: f3（`- ` でリスト ∥ その段落を割る）と f4（3つの段落を貼る ∥ その段落を消す）', async ({
  browser,
  browserName,
}) => {
  // Firefox の setOffline は開いている WebSocket を切らない（字が先に届く）ので、Chromium だけで見る（順は単体テスト
  // rule-paste.test.ts でも見る）。
  test.skip(browserName !== 'chromium', 'setOffline で同時の直しを作るのは Chromium だけ')
  test.setTimeout(240_000)
  const a = await signIn(browser)
  const id = await makeDeck(a.page, '<p>-ab</p>\n<p>x</p>\n<p>abcd</p>\n<p>z</p>', 'abcd')
  const b = await signIn(browser)
  await openDeck(b.page, id, 2)
  await expect(source(b.page, 2)).toHaveValue('<p>-ab</p>\n<p>x</p>\n<p>abcd</p>\n<p>z</p>')
  await shown(b.page)

  // f3: a が `- ` でリストに変える ∥ b がその段落を割る（互いに届く前に）。
  for (const s of [a, b]) await editTop(s.page, 1)
  await a.page.keyboard.press('ArrowRight')
  for (let i = 0; i < 2; i++) await b.page.keyboard.press('ArrowRight')
  await b.context.setOffline(true)
  await b.page.keyboard.press('Enter')
  await expect(source(b.page, 2)).toHaveValue('<p>-a</p><p>b</p>\n<p>x</p>\n<p>abcd</p>\n<p>z</p>')
  await a.page.keyboard.type(' ')
  await expect(source(a.page, 2)).toHaveValue('<ul><li>ab</li></ul>\n<p>x</p>\n<p>abcd</p>\n<p>z</p>')
  await b.context.setOffline(false)
  // 10.6 の f3: A は操作を戻し、`- ` の付いた段落に戻る。2人の画面が同時に後始末をすると B の割りも消える（単体テスト）。
  // 本物の画面では後始末の時がずれ、A が先に戻すと、その時もう釣り合うので B の割りは残る。どちらもリストは残らない。
  await expect
    .poll(
      async () => {
        const [x, y] = await Promise.all([source(a.page, 2).inputValue(), source(b.page, 2).inputValue()])
        return x === y ? x : `differs: ${x} | ${y}`
      },
      { timeout: 20_000 },
    )
    .toMatch(/^(<p>- ab<\/p>|<p>- a<\/p><p>b<\/p>)\n<p>x<\/p>\n<p>abcd<\/p>\n<p>z<\/p>$/)
  const f3 = await source(a.page, 2).inputValue()
  console.log(`TJ9D-F3 ${f3}`)
  const head = f3.startsWith('<p>- ab</p>') ? '<p>- ab</p>' : '<p>- a</p><p>b</p>'
  const at = head === '<p>- ab</p>' ? 3 : 4
  for (const s of [a, b]) {
    await layer(s.page).focus()
    await s.page.keyboard.press('Escape')
  }

  // f4: a が段落の途中に3つの段落を貼る ∥ b がその段落を消す。
  await editTop(a.page, at)
  for (let i = 0; i < 2; i++) await a.page.keyboard.press('ArrowRight')
  await selectTop(b.page, at)
  await b.context.setOffline(true)
  await b.page.keyboard.press('Delete')
  await expect(source(b.page, 2)).not.toHaveValue(/abcd/)
  await paste(a.page, '<p>1</p><p>2</p><p>3</p>', '1\n2\n3')
  await expect(source(a.page, 2)).toHaveValue(`${head}\n<p>x</p>\n<p>ab1</p><p>2</p><p>3cd</p>\n<p>z</p>`)
  await b.context.setOffline(false)
  await expect
    .poll(
      async () => {
        const [x, y] = await Promise.all([source(a.page, 2).inputValue(), source(b.page, 2).inputValue()])
        return x === y ? x : `differs: ${x} | ${y}`
      },
      { timeout: 20_000 },
    )
    .not.toMatch(/differs|abcd|[123]/)
  await expect(structNote(a.page)).toHaveAttribute('data-reason', 'pasteLost')
  await expect(structNote(a.page)).toContainText('貼り付けが、ほかの人の直しと重なりました。もう一度貼ってください')
  console.log(`TJ9D-F4 ${await source(a.page, 2).inputValue()}`)
  check(a)
  check(b)
  await b.context.close()
  await a.context.close()
})

test('最初の確かめ 2: 型の欄（Tiptap）で、URL と空白・`[文字](URL)`・項目の中の `- `・`2. `・貼った文字の `**` を見る', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '型の欄の決まりは、ブラウザーで変わらない。比べる1回だけ')
  test.setTimeout(180_000)
  const owner = await signIn(browser)
  const page = owner.page
  const created = await page.evaluate(async () => {
    const res = await fetch('/api/slides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '【試し】型の欄の決まり',
        slides: [{ layout: 'content', slots: { title: '型', body: 'start' } }],
      }),
    })
    return { status: res.status, json: (await res.json()) as { id: string } }
  })
  expect(created.status).toBe(201)
  const id = created.json.id
  await openDeck(page, id)
  const body = page.getByRole('textbox', { name: '1 枚めの本文' })
  await expect(body).toBeVisible()
  const md = async () => {
    const res = await page.evaluate(async (deck) => (await fetch(`/api/slides/${deck}`)).json(), id)
    const slide = (res as { slides: { slots: { name: string; markdown: string }[] }[] }).slides[0]
    return slide?.slots.find((s) => s.name === 'body')?.markdown ?? ''
  }
  const line = async (text: string) => {
    await page.keyboard.press('Enter')
    await page.keyboard.type(text)
  }
  await body.click()
  await page.keyboard.press('ControlOrMeta+End')
  await line('see https://ex.com/a q')
  await line('[label](https://ex.com/b) q')
  await line('2. two')
  await line('- item')
  await line('- inner')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await body.evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', 'pasted **bold** text')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect.poll(md, { timeout: 15_000 }).toContain('pasted')
  await page.waitForTimeout(1500)
  const html = await body.evaluate((el) => el.innerHTML)
  const out = await md()
  console.log(`TJ9D-TIPTAP-MD ${JSON.stringify(out)}`)
  console.log(`TJ9D-TIPTAP-HTML ${JSON.stringify(html)}`)
  check(owner)
  await owner.context.close()
})
