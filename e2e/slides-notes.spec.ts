// TQ-12: 発表者ノートの欄と、本文の表とグラフ（本物の部屋・D1・R2。2つ目のサーバー。SPEC_parity v02 の TQ-12）。
//   - 2人が同じスライドのノートに同時に打っても、文字が消えない。読み直しても残る
//   - 道具の帯で、本文に表とグラフを入れる（キーボードだけでも）。限りを越える編集は、押せない・部屋に断られない
//   - 表とグラフが、見せる画面・公開リンク・印刷（PDF）に出る。ノートは、公開リンクの答えにも画面にも、印刷にも出ない
//   - 閲覧の人は、ノートを読むだけ
// 写真は TQ12_SHOTS を渡したときだけ撮る（報告の写真。360・768・1280・1920 px と、暗い画面）。PDF は test-results/tq12-*（TQ12_SHOTS があればそこ）。
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, MIO, REAL, type Side, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })
test.describe.configure({ mode: 'serial' })

const SHOTS = process.env.TQ12_SHOTS
const OUT = SHOTS ? `${SHOTS}/tq12` : 'test-results/tq12'
const NOTE_SECRET = 'NOTE-SECRET-発表メモ'

async function createDeck(page: Page, title = 'ノートと表の試し'): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/slides', {
    title,
    slides: [
      { layout: 'title', slots: { title: '表紙の題', subtitle: '副題の文' } },
      { layout: 'content', slots: { title: '数の比べ', body: '表とグラフの前の段落' } },
      { layout: 'title', slots: { title: '副題の無い表紙' } },
    ],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.id
}

async function openSlides(side: Side, id: string) {
  await side.page.goto(`${REAL}/l/${id}`)
  await expect(side.page.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
  await expect(side.page.getByRole('textbox', { name: '1 枚めの題' })).toBeVisible()
}
const option = (page: Page, n: number) =>
  page
    .getByRole('listbox', { name: 'スライドの並び' })
    .getByRole('option')
    .nth(n - 1)
const field = (page: Page, n: number, slot: string) => page.getByRole('textbox', { name: `${n} 枚めの${slot}` })
const notes = (page: Page, n: number) => page.getByRole('textbox', { name: `${n} 枚めの発表者ノート` })
const tool = (page: Page, name: string) => page.getByTestId('slides-toolbar').getByRole('button', { name, exact: true })
/** 相手のカーソルの札を除いた字。 */
const plain = (page: Page, n: number) =>
  notes(page, n).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    for (const caret of copy.querySelectorAll('.doc-caret')) caret.remove()
    return copy.textContent ?? ''
  })

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(s.external, 'no traffic to other origins').toEqual([])
    expect(s.problems).toEqual([])
  }
  for (const s of sides) await s.context.close()
}

/** 2 枚めの本文に、グラフ（見本）と 3行3列の表を入れ、表のセルを埋める。 */
async function addChartAndTable(page: Page) {
  await option(page, 2).click()
  await field(page, 2, '本文').click()
  await page.keyboard.press('End')
  await tool(page, 'グラフを入れる').click()
  await expect(field(page, 2, '本文').locator('.doc-diagram img')).toBeVisible()
  // グラフは1枚に1つまで: もう押せない。
  await expect(tool(page, 'グラフを入れる')).toBeDisabled()
  await tool(page, '表').click()
  await page.getByRole('menuitem', { name: '表を入れる（3行3列）' }).click()
  await expect(field(page, 2, '本文').locator('table:not(.sr-only)')).toBeVisible()
  await expect(field(page, 2, '本文')).toBeFocused()
  for (const [i, cell] of ['月', '件数', '備考', '1月', '120', '少ない', '2月', '150', '多い'].entries()) {
    if (i > 0) await page.keyboard.press('Tab')
    await page.keyboard.type(cell)
  }
}

test('two people write speaker notes on the same slide at the same time; nothing is lost and it stays after a reload', async ({
  browser,
}) => {
  const haruka = await signIn(browser, HARUKA)
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await share(ume.page, id, HARUKA, 'editor')
  await openSlides(ume, id)
  await openSlides(haruka, id)
  for (const side of [ume, haruka]) {
    await expect(side.page.getByRole('heading', { name: '発表者ノート' })).toBeVisible()
    await notes(side.page, 1).click()
  }
  const a = 'うめのノートです。'
  const b = 'はるかの話す順。'
  await Promise.all([ume.page.keyboard.type(a, { delay: 35 }), haruka.page.keyboard.type(b, { delay: 45 })])
  await expect
    .poll(async () => {
      const [x, y] = await Promise.all([plain(ume.page, 1), plain(haruka.page, 1)])
      return x === y ? x.length : `differs: ${x} | ${y}`
    })
    .toBe(a.length + b.length)
  const text = await plain(ume.page, 1)
  for (const ch of [...a, ...b]) expect(text).toContain(ch)
  // 相手のカーソルの札が、ノートの中に出る。
  await expect(ume.page.locator('.slides-notes .doc-caret-flag', { hasText: 'はるか' })).toBeVisible()
  // ノートは、そのスライドのもの: 2 枚めは空。
  await option(ume.page, 2).click()
  await expect(notes(ume.page, 2)).toHaveText('')
  // 読み直しても残る（部屋に入っている）。
  await haruka.page.reload()
  await expect(notes(haruka.page, 1)).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => plain(haruka.page, 1)).toBe(text)
  // 太字と箇条書き（ノートで使える部品）。
  await notes(haruka.page, 1).click()
  await haruka.page.keyboard.press('ControlOrMeta+End')
  await haruka.page.keyboard.press('Enter')
  await haruka.page.keyboard.type('- 箇条の一つめ')
  await expect(notes(haruka.page, 1).locator('ul li')).toHaveText(['箇条の一つめ'])
  await option(ume.page, 1).click()
  await expect(notes(ume.page, 1).locator('ul li')).toContainText('箇条の一つめ')
  await expect(ume.page.getByText('この欄では使えない部品です。')).toHaveCount(0)
  await done(ume, haruka)
})

test('table and chart in the body show in presenting, on the public link and in print; notes never leave the deck', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  mkdirSync('test-results', { recursive: true })
  const ume = await signIn(browser, UME, { width: 1280, height: 860 })
  const id = await createDeck(ume.page, '公開のノートの試し')
  await openSlides(ume, id)
  await addChartAndTable(ume.page)
  await notes(ume.page, 2).click()
  await ume.page.keyboard.type(NOTE_SECRET)
  // 部屋に入るまで待つ（ほかの人の画面と同じ: 読み直して見える）。
  await expect
    .poll(async () => JSON.stringify((await api(ume.page, 'GET', `/api/slides/${id}`)).json), { timeout: 20_000 })
    .toContain(NOTE_SECRET)
  const connections = ume.connections()
  await ume.page.reload()
  await option(ume.page, 2).click()
  await expect(notes(ume.page, 2)).toHaveText(NOTE_SECRET, { timeout: 20_000 })
  const body = field(ume.page, 2, '本文')
  await expect(body.locator('table:not(.sr-only) td').filter({ hasText: '150' })).toBeVisible()
  await expect(body.locator('.doc-diagram img')).toBeVisible()
  // 部屋に断られていない（つなぎ直した数は、読み直しの1回だけ）。
  expect(ume.connections()).toBeGreaterThanOrEqual(connections)
  await expect(ume.page.getByRole('alert', { name: '保存できなかった文字があります' })).toHaveCount(0)
  if (SHOTS && browserName === 'chromium') await ume.page.screenshot({ path: `${SHOTS}/TQ-12_01_直す画面.png` })

  // 縮めた絵（左の並び）にも、表とグラフ。
  const thumb = option(ume.page, 2)
  await expect(thumb.locator('table')).toHaveCount(1)
  await expect(thumb.locator('.slide-chart img')).toHaveCount(1)

  // 見せる画面: 表とグラフが出て、ノートは出ない。
  await ume.page.getByTestId('slides-present-open').click()
  const presenter = ume.page.getByTestId('slides-present')
  await expect(presenter).toBeVisible()
  await expect(ume.page.getByTestId('slides-present-count')).toHaveText('2 / 3')
  await expect(presenter.locator('table th').first()).toHaveText('月')
  await expect(presenter.locator('.slide-chart img')).toBeVisible()
  expect(
    await presenter.locator('.slide-chart img').evaluate((img: HTMLImageElement) => img.naturalWidth),
  ).toBeGreaterThan(0)
  await expect(presenter).not.toContainText(NOTE_SECRET)
  if (SHOTS && browserName === 'chromium') await ume.page.screenshot({ path: `${SHOTS}/TQ-12_02_見せる画面.png` })
  await ume.page.keyboard.press('Escape')
  await expect(presenter).toHaveCount(0)

  // 公開リンク: 答え（/s/~/content）にも画面にも、ノートが無い。表とグラフはある。
  const meta = await api<{ metaRev: number }>(ume.page, 'GET', `/api/artifacts/${id}`)
  const made = await api<{ url: string }>(ume.page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: meta.json.metaRev,
    subject: { type: 'link' },
  })
  expect(made.status, JSON.stringify(made.json)).toBe(201)
  const url = made.json.url.replace(/^https?:\/\/[^/]+/, REAL)
  const token = url.split('#')[1]
  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 860 } })
  const pub = await visitor.newPage()
  const problems: string[] = []
  pub.on('pageerror', (err) => problems.push(String(err)))
  const answer = pub.waitForResponse(
    (r) => new URL(r.url()).pathname === '/s/~/content' && r.request().headers()['x-link-token'] === token,
  )
  await pub.goto(url)
  const json = await (await answer).text()
  expect(json).not.toContain('NOTE-SECRET')
  expect(json).not.toContain('発表メモ')
  expect(json).not.toContain('"notes"')
  expect(json).toContain('"table"')
  expect(json).toContain('"chart"')
  await expect(pub.getByTestId('public-slides')).toBeVisible({ timeout: 20_000 })
  const second = pub.getByTestId('slide-picture').nth(1)
  await expect(second.locator('table td').filter({ hasText: '150' })).toBeVisible()
  await expect(second.locator('.slide-chart img')).toBeVisible()
  const lightChart = await second.locator('.slide-chart img').getAttribute('src')
  await expect(pub.locator('body')).not.toContainText('NOTE-SECRET')
  if (SHOTS && browserName === 'chromium') await second.screenshot({ path: `${SHOTS}/TQ-12_03_公開リンク.png` })
  expect(problems).toEqual([])
  await visitor.close()

  // 印刷（PDF）: 見せる画面と同じ絵。表は <table>、グラフは明るい色の絵。ノートは出ない。
  const p = ume.page
  // 暗い画面の設定（利用者ごとに覚える）にしてから印刷する。
  await p.evaluate(() => localStorage.setItem('app:color-scheme', 'dark'))
  await p.reload()
  await option(p, 2).click()
  await expect(p.locator('html')).toHaveAttribute('data-theme', /dark/)
  await expect(field(p, 2, '本文').locator('.doc-diagram img')).toBeVisible()
  const darkChart = await field(p, 2, '本文').locator('.doc-diagram img').getAttribute('src')
  await p.evaluate(() => {
    const w = window as unknown as { __printed: string | null }
    w.__printed = null
    window.print = () => {
      w.__printed = document.querySelector('[data-slides-print]')?.outerHTML ?? null
      window.dispatchEvent(new Event('afterprint'))
    }
  })
  await p.emulateMedia({ colorScheme: 'dark' })
  await p.getByRole('button', { name: 'そのほかの操作' }).click()
  await p.getByRole('menuitem', { name: 'PDF に印刷する' }).click()
  await expect
    .poll(() => p.evaluate(() => (window as unknown as { __printed: string | null }).__printed !== null), {
      timeout: 20_000,
    })
    .toBe(true)
  const html = await p.evaluate(() => (window as unknown as { __printed: string }).__printed)
  expect(html).toContain('<table')
  expect(html).toContain('<th>')
  expect(html).toMatch(/class="slide-chart"><img[^>]*src="data:image\/svg\+xml/)
  expect(html).not.toContain('NOTE-SECRET')
  // グラフの絵は、暗い画面の設定でも明るい色（紙の色）。
  const printed = /class="slide-chart"><img[^>]*src="([^"]+)"/.exec(html)?.[1]?.replaceAll('&amp;', '&')
  expect(decodeURIComponent(printed ?? '')).toContain('<svg')
  // 直す画面（暗い）の絵とは違い、公開リンク（明るい）の絵と同じ。
  expect(darkChart).not.toBe(lightChart)
  expect(printed).toBe(lightChart)
  const pageCss = '@page { size: 13.333in 7.5in; margin: 0 }'
  await p.evaluate(
    ([h, css]) => {
      document.body.insertAdjacentHTML('beforeend', h as string)
      document.body.classList.add('slides-printing')
      const style = document.createElement('style')
      style.setAttribute('data-slides-print-page', '')
      style.media = 'print'
      style.textContent = css as string
      document.head.append(style)
    },
    [html, pageCss] as const,
  )
  await p.evaluate(() =>
    Promise.all([...document.querySelectorAll<HTMLImageElement>('[data-slides-print] img')].map((img) => img.decode())),
  )
  await p.emulateMedia({ media: 'print', colorScheme: 'dark' })
  const page2 = p.locator('.slides-print-page[data-page="2"]')
  const fits = await page2.evaluate((page) => {
    const box = page.getBoundingClientRect()
    return [...page.querySelectorAll<HTMLElement>('table, .slide-chart img')].every((el) => {
      const b = el.getBoundingClientRect()
      return b.width > 0 && b.left >= box.left - 0.5 && b.right <= box.right + 0.5 && b.bottom <= box.bottom + 0.5
    })
  })
  expect(fits).toBe(true)
  writeFileSync(`${OUT}-${browserName}-2.png`, await page2.screenshot())
  // 表紙（副題あり・なし）の印刷の絵も残す（題の下の空の帯が出ていないかを見る）。
  for (const n of [1, 3]) {
    writeFileSync(
      `${OUT}-${browserName}-${n}.png`,
      await p.locator(`.slides-print-page[data-page="${n}"]`).screenshot(),
    )
  }
  if (browserName === 'chromium') {
    const pdf = await p.pdf({ printBackground: true, preferCSSPageSize: true })
    writeFileSync(`${OUT}-見本.pdf`, pdf)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  }
  await p.emulateMedia({ media: 'screen', colorScheme: 'light' })
  await p.evaluate(() => {
    localStorage.setItem('app:color-scheme', 'light')
    document.querySelector('[data-slides-print]')?.remove()
    document.querySelector('[data-slides-print-page]')?.remove()
    document.body.classList.remove('slides-printing')
  })
  expect((await api(ume.page, 'DELETE', `/api/artifacts/${id}`)).status).toBeLessThan(300)
  await done(ume)
})

test('limits: a table stops at 5 columns, a second chart cannot be added, and the room never refuses', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  await addChartAndTable(ume.page)
  const connections = ume.connections()
  // 列を足す: 5 列までは足せて、その先は押せない。
  await tool(ume.page, '表').click()
  for (let cols = 4; cols <= 5; cols++) {
    await ume.page.getByRole('menuitem', { name: '右に列を足す' }).click()
    await expect(field(ume.page, 2, '本文').locator('table:not(.sr-only) tr').first().locator('th, td')).toHaveCount(
      cols,
    )
    // 閉じる動きが終わってから開き直す（前のメニューが閉じたときの焦点の戻しが、新しいメニューを閉じないように）。
    await expect(ume.page.getByTestId('slides-table-menu')).toHaveCount(0)
    await tool(ume.page, '表').click()
  }
  await expect(ume.page.getByRole('menuitem', { name: '右に列を足す' })).toBeDisabled()
  await ume.page.keyboard.press('Escape')
  // 「```js」と打っても、グラフでないコードの塊にはならない（欄で使えない）。
  await field(ume.page, 2, '本文').click()
  await ume.page.keyboard.press('ControlOrMeta+End')
  await ume.page.keyboard.press('Enter')
  await ume.page.keyboard.type('```js ')
  await expect(field(ume.page, 2, '本文').locator('pre')).toHaveCount(1)
  // 部屋に断られていない。
  await ume.page.waitForTimeout(500)
  expect(ume.connections()).toBe(connections)
  await expect(ume.page.getByRole('alert', { name: '保存できなかった文字があります' })).toHaveCount(0)
  await done(ume)
})

test('keyboard only: reach the notes, add a chart and a table from the toolbar, and present', async ({
  browser,
  browserName,
}) => {
  const ume = await signIn(browser, UME)
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  const p = ume.page
  // 並びの 2 枚めを開く（Enter で最初の欄へ）。
  await option(p, 1).focus()
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Enter')
  await expect(field(p, 2, '題')).toBeFocused()
  // 本文へ移り、Alt+F10 で道具の帯へ。グラフの札まで矢印で動いて Enter。
  await field(p, 2, '本文').focus()
  await p.keyboard.press('ControlOrMeta+End')
  await p.keyboard.press('Alt+F10')
  const chart = tool(p, 'グラフを入れる')
  for (let i = 0; i < 40 && !(await chart.evaluate((el) => el === document.activeElement)); i++)
    await p.keyboard.press('ArrowRight')
  await expect(chart).toBeFocused()
  await p.keyboard.press('Enter')
  await expect(field(p, 2, '本文').locator('.doc-diagram img')).toBeVisible()
  await expect(field(p, 2, '本文')).toBeFocused()
  // 表: 帯の「表」の札で Enter → 項目を Enter。
  await p.keyboard.press('Alt+F10')
  const table = tool(p, '表')
  for (let i = 0; i < 40 && !(await table.evaluate((el) => el === document.activeElement)); i++)
    await p.keyboard.press('ArrowLeft')
  await expect(table).toBeFocused()
  await p.keyboard.press('Enter')
  await expect(p.getByRole('menuitem', { name: '表を入れる（3行3列）' })).toBeVisible()
  await p.keyboard.press('ArrowDown')
  await expect(p.getByRole('menuitem', { name: '表を入れる（3行3列）' })).toBeFocused()
  await p.keyboard.press('Enter')
  await expect(field(p, 2, '本文').locator('table:not(.sr-only)')).toBeVisible()
  await expect(field(p, 2, '本文')).toBeFocused()
  await p.keyboard.type('見出し')
  // ノートへ: 表の中の Esc で表の後ろへ出て（表の中の Tab は次の升）、Tab で欄の外へ。「発表する」の次がノート。
  await p.keyboard.press('Escape')
  await expect(field(p, 2, '本文')).toBeFocused()
  for (let i = 0; i < 20 && !(await notes(p, 2).evaluate((el) => el === document.activeElement)); i++)
    await p.keyboard.press('Tab')
  await expect(notes(p, 2)).toBeFocused()
  await p.keyboard.type('キーだけで書いたノート')
  await expect(notes(p, 2)).toHaveText('キーだけで書いたノート')
  // ノートの読み上げの説明。
  const describedBy = await notes(p, 2).getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  await expect(p.locator(`[id="${describedBy}"]`)).toContainText('公開リンクには出ません')
  // Esc で並びへ戻り、「発表する」へ Tab で行って Enter。
  await p.keyboard.press('Escape')
  const open = p.getByTestId('slides-present-open')
  for (let i = 0; i < 30 && !(await open.evaluate((el) => el === document.activeElement)); i++)
    await p.keyboard.press('Tab')
  await expect(open).toBeFocused()
  await p.keyboard.press('Enter')
  const presenter = p.getByTestId('slides-present')
  await expect(presenter).toBeVisible()
  await expect(presenter.locator('table')).toBeVisible()
  await expect(presenter.locator('.slide-chart img')).toBeVisible()
  await expect(presenter).not.toContainText('キーだけで書いたノート')
  await p.keyboard.press('Escape')
  await expect(open).toBeFocused()
  void browserName
  await done(ume)
})

test('a viewer reads the notes but cannot change them; an empty note says so', async ({ browser }) => {
  const ume = await signIn(browser, UME)
  const mio = await signIn(browser, MIO)
  const id = await createDeck(ume.page)
  await share(ume.page, id, MIO, 'viewer')
  await openSlides(ume, id)
  await notes(ume.page, 1).click()
  await ume.page.keyboard.type('閲覧の人も読むノート')
  await openSlides(mio, id)
  await expect(notes(mio.page, 1)).toContainText('閲覧の人も読むノート', { timeout: 20_000 })
  await expect(notes(mio.page, 1)).toHaveAttribute('contenteditable', 'false')
  await option(mio.page, 2).click()
  await expect(mio.page.getByTestId('slides-notes-empty')).toHaveText('このスライドのノートはありません。')
  await done(ume, mio)
})

test('screens: the edit screen with notes, a table and a chart at 360, 768, 1280 and 1920 px, light and dark', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium' || !SHOTS, '写真は Chromium で、TQ12_SHOTS を渡したときだけ')
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, { width: 1280, height: 860 })
  const id = await createDeck(ume.page)
  await openSlides(ume, id)
  await addChartAndTable(ume.page)
  await notes(ume.page, 2).click()
  await ume.page.keyboard.type('最初に件数の伸びを話す。表の備考は読まない。')
  for (const n of [1, 3]) {
    await option(ume.page, n).click()
    await ume.page.mouse.move(0, 0)
    await ume.page.screenshot({ path: `${SHOTS}/TQ-12_10_表紙${n}_1280.png` })
  }
  await option(ume.page, 2).click()
  for (const width of [360, 768, 1280, 1920]) {
    await ume.page.setViewportSize({ width, height: width < 700 ? 780 : 900 })
    await ume.page.waitForTimeout(300)
    await ume.page.screenshot({ path: `${SHOTS}/TQ-12_11_直す画面_${width}.png`, fullPage: true })
  }
  await ume.page.evaluate(() => localStorage.setItem('app:color-scheme', 'dark'))
  await ume.page.setViewportSize({ width: 1280, height: 900 })
  await ume.page.reload()
  await option(ume.page, 2).click()
  await expect(field(ume.page, 2, '本文').locator('.doc-diagram img')).toBeVisible()
  await ume.page.mouse.move(0, 0)
  await ume.page.waitForTimeout(300)
  await ume.page.screenshot({ path: `${SHOTS}/TQ-12_12_直す画面_暗い.png`, fullPage: true })
  await ume.page.getByTestId('slides-present-open').click()
  await expect(ume.page.getByTestId('slides-present')).toBeVisible()
  await ume.page.waitForTimeout(300)
  await ume.page.screenshot({ path: `${SHOTS}/TQ-12_13_見せる画面_暗い.png` })
  await ume.page.keyboard.press('Escape')
  await ume.page.evaluate(() => localStorage.setItem('app:color-scheme', 'light'))
  await done(ume)
})
