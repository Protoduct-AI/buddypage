// TQ-13: スライドの PDF の書き出し（ブラウザーの印刷）を、本物の Worker（本物の部屋・D1・R2。2つ目のサーバー）で確かめる。
//   - 閲覧の人が「…」→「PDF に印刷する」。押すまで書き出しの部品を読み込まない
//   - 10 枚が 10 ページ（Chromium は本物の PDF を作り、ページの数と紙の大きさ 960×540 pt を読む）
//   - 端が切れない（印刷の見た目で、どの欄の箱も、その紙の中に収まる。Chromium と Firefox）
//   - 暗い画面でも紙は明るい。画像（同じオリジンの添付）が入る。隠れた欄は出ない
//   - 外への通信が起きない。公開リンクの画面に書き出しが無い
// PDF と、その絵は test-results/tq13-*（報告に使う）。
import { mkdirSync, writeFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, REAL, share, signIn, UME } from './fixtures/board'

test.use({ locale: 'ja-JP' })

const OUT = 'test-results/tq13'

async function uploadPng(page: Page, id: string, color: string): Promise<string> {
  return page.evaluate(
    async ([deck, fill]) => {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 240
      const g = canvas.getContext('2d') as CanvasRenderingContext2D
      g.fillStyle = fill as string
      g.fillRect(0, 0, 320, 240)
      const blob = await new Promise<Blob>((ok) => canvas.toBlob((b) => ok(b as Blob), 'image/png'))
      const res = await fetch(`/api/artifacts/${deck}/attachments`, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: blob,
      })
      return ((await res.json()) as { id: string }).id
    },
    [id, color] as const,
  )
}

/** 「…」→ 書き出しの項目を押す。 */
async function exportVia(page: Page, name: string) {
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  const item = page.getByRole('menuitem', { name })
  await expect(item).toBeEnabled()
  await item.click()
}

/** PDF のページの数と、各ページの MediaBox（pt）。 */
function pdfPages(pdf: Buffer): { count: number; boxes: string[] } {
  const text = pdf.toString('latin1')
  const count = (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length
  const boxes = [...text.matchAll(/\/MediaBox\s*\[\s*([\d.\s]+)\]/g)].map((m) => m[1]!.trim().replace(/\s+/g, ' '))
  return { count, boxes }
}

test('閲覧の人が、10 枚のデッキを PDF に印刷する（1枚1ページ、端が切れない、外へ通信しない）', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  mkdirSync('test-results', { recursive: true })
  const ume = await signIn(browser, UME, { width: 1280, height: 860 })
  const haruka = await signIn(browser, HARUKA, { width: 1280, height: 860 })

  // 10 枚: 表紙・区切り・本文（長い箇条書き）・2列・画像つき（左右）。
  const slides = [
    { layout: 'title', slots: { title: '書き出しの見本', subtitle: '2026 年 12 月' } },
    { layout: 'section', slots: { title: '第1部' } },
    ...Array.from({ length: 5 }, (_, i) => ({
      layout: 'content',
      slots: {
        title: `本文 ${i + 1} 枚め`,
        body: Array.from(
          { length: 6 },
          (_, j) => `- 項目 ${j + 1}: とても長い説明の文がここに入り、右の端まで届いて折り返す`,
        ).join('\n'),
      },
    })),
    { layout: 'two_column', slots: { title: '2列', body: '左の本文', body2: '右の本文' } },
    { layout: 'image_left', slots: { title: '画像（左）', body: '画像の横の文' } },
    { layout: 'image_right', slots: { title: '画像（右）', body: '最後のスライド' } },
  ]
  const created = await api<{ id: string }>(ume.page, 'POST', '/api/slides', { title: '書き出しの見本', slides })
  expect(created.status, JSON.stringify(created.json)).toBe(201)
  const id = created.json.id
  await share(ume.page, id, HARUKA, 'viewer')
  await ume.page.goto(`${REAL}/l/${id}`)
  await expect(ume.page.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
  const blue = await uploadPng(ume.page, id, '#1f6feb')
  const red = await uploadPng(ume.page, id, '#d1242f')
  const deck = (await api<{ version: number; slides: { id: string }[] }>(ume.page, 'GET', `/api/slides/${id}`)).json
  expect(deck.slides).toHaveLength(10)
  const edit = await api(ume.page, 'POST', `/api/slides/${id}/edit`, {
    base_version: deck.version,
    ops: [
      { op: 'set_slot', slide: deck.slides[8]!.id, slot: 'image', markdown: `![青い図](attachment:${blue})` },
      { op: 'set_slot', slide: deck.slides[9]!.id, slot: 'image', markdown: `![赤い図](attachment:${red})` },
      // 2列 → 本文に替えると、右の欄は隠れる（PDF にも出ない）。
      { op: 'set_layout', slide: deck.slides[7]!.id, layout: 'content' },
    ],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)

  // 閲覧の人（はるか）。暗い画面の設定にする（紙は明るい）。
  const h = haruka.page
  await h.emulateMedia({ colorScheme: 'dark' })
  const scripts: string[] = []
  h.on('request', (r) => {
    if (r.resourceType() === 'script') scripts.push(new URL(r.url()).pathname)
  })
  await h.goto(`${REAL}/l/${id}`)
  await expect(h.getByRole('listbox', { name: 'スライドの並び' })).toBeVisible({ timeout: 20_000 })
  // 閲覧の人には道具の帯が無い（書き出しは「…」の中）。
  await expect(h.getByTestId('slides-toolbar')).toHaveCount(0)
  const printChunk = (names: string[]) => names.filter((n) => /\/assets\/print-[^/]+\.js$/.test(n))
  expect(printChunk(scripts)).toEqual([])
  const requests: string[] = []
  h.on('request', (r) => requests.push(r.url()))

  // 印刷の画面の代わりに、その時のページの様子を残す（印刷用の中身は、印刷の間だけある）。
  await h.evaluate(() => {
    const w = window as unknown as { __printed: string | null; __title: string; __pageCss: string[] }
    w.__printed = null
    window.print = () => {
      w.__printed = document.querySelector('[data-slides-print]')?.outerHTML ?? null
      w.__title = document.title
      w.__pageCss = [...document.querySelectorAll('head > [data-slides-print-page]')].map((el) => el.textContent ?? '')
      window.dispatchEvent(new Event('afterprint'))
    }
  })
  await h.getByRole('button', { name: 'そのほかの操作' }).click()
  await expect(h.getByRole('menuitem', { name: 'PDF に印刷する' })).toBeVisible()
  await h.waitForTimeout(400)
  if (browserName === 'chromium') await h.screenshot({ path: `${OUT}-menu.png` })
  await h.keyboard.press('Escape')
  await exportVia(h, 'PDF に印刷する')
  await expect
    .poll(() => h.evaluate(() => (window as unknown as { __printed: string | null }).__printed !== null), {
      timeout: 20_000,
    })
    .toBe(true)
  const printed = await h.evaluate(() => {
    const w = window as unknown as { __printed: string; __title: string; __pageCss: string[] }
    return { html: w.__printed, title: w.__title, pageCss: w.__pageCss }
  })
  // 名前つきのページを使わないブラウザーのための、名前なしの紙の大きさ（印刷の間だけ）。
  expect(printed.pageCss).toEqual(['@page { size: 13.333in 7.5in; margin: 0 }'])
  await expect(h.locator('[data-slides-print-page]')).toHaveCount(0)
  expect(printChunk(scripts).length).toBe(1)
  expect(printed.title).toBe('書き出しの見本')
  expect(printed.html).not.toContain('<script')
  expect(printed.html).not.toContain('右の本文')
  expect(printed.html).toContain(`/attachments/${blue}`)
  expect(printed.html).toContain(`/attachments/${red}`)
  // 片付いている（印刷用の中身はページに残らない）。
  await expect(h.locator('[data-slides-print]')).toHaveCount(0)
  await expect(h.getByText('書き出せませんでした')).toHaveCount(0)

  // 印刷の見た目で確かめる: 印刷用の中身を戻して、印刷の見た目に切り替える。
  await h.evaluate(
    ([html, css]) => {
      document.body.insertAdjacentHTML('beforeend', html as string)
      document.body.classList.add('slides-printing')
      const style = document.createElement('style')
      style.setAttribute('data-slides-print-page', '')
      style.media = 'print'
      style.textContent = css as string
      document.head.append(style)
    },
    [printed.html, printed.pageCss[0]!] as const,
  )
  await h.evaluate(() =>
    Promise.all([...document.querySelectorAll<HTMLImageElement>('[data-slides-print] img')].map((img) => img.decode())),
  )
  expect(await h.evaluate(() => getComputedStyle(document.querySelector('[data-slides-print]')!).display)).toBe('none')
  await h.emulateMedia({ media: 'print', colorScheme: 'dark' })
  const look = await h.evaluate(() => {
    const root = document.querySelector('[data-slides-print]') as HTMLElement
    const pages = [...root.querySelectorAll<HTMLElement>('.slides-print-page')]
    const app = document.querySelector('#root') as HTMLElement | null
    const outside: string[] = []
    for (const [i, page] of pages.entries()) {
      const p = page.getBoundingClientRect()
      for (const box of page.querySelectorAll<HTMLElement>('.slide-box, img')) {
        const b = box.getBoundingClientRect()
        if (b.left < p.left - 0.5 || b.top < p.top - 0.5 || b.right > p.right + 0.5 || b.bottom > p.bottom + 0.5)
          outside.push(`${i + 1}:${box.dataset.slot ?? box.tagName}`)
      }
    }
    const paper = root.querySelector('.slide-paper') as HTMLElement
    const light = (rgb: string) => {
      const [r = 0, g = 0, b = 0] = (rgb.match(/[\d.]+/g) ?? []).map(Number)
      return 0.299 * r + 0.587 * g + 0.114 * b
    }
    return {
      display: getComputedStyle(root).display,
      appHidden: app ? getComputedStyle(app).display === 'none' : true,
      pages: pages.length,
      sizes: [...new Set(pages.map((p) => `${p.getBoundingClientRect().width}x${p.getBoundingClientRect().height}`))],
      outside,
      // 紙は明るく、字は暗い（暗い画面の設定でも）。
      paperLight: light(getComputedStyle(paper).backgroundColor) > 200,
      inkDark: light(getComputedStyle(paper).color) < 120,
      images: [...root.querySelectorAll('img')].map((img) => (img as HTMLImageElement).naturalWidth),
    }
  })
  expect(look).toEqual({
    display: 'block',
    appHidden: true,
    pages: 10,
    sizes: ['1280x720'],
    outside: [],
    paperLight: true,
    inkDark: true,
    images: [320, 320],
  })
  // 絵（SPEC_parity v02 の TQ-13: Chrome 系と Firefox の絵）: 印刷の見た目の 1・3・9 枚めを、各ブラウザーで残す。
  for (const n of [1, 3, 9]) {
    const shot = await h.locator(`.slides-print-page[data-page="${n}"]`).screenshot()
    expect(shot.length).toBeGreaterThan(1000)
    writeFileSync(`${OUT}-${browserName}-${n}.png`, shot)
  }

  // Chromium: 本物の PDF にして、ページの数と紙の大きさを読む（13.333×7.5 in = 960×540 pt）。
  if (browserName === 'chromium') {
    const pdf = await h.pdf({ printBackground: true, preferCSSPageSize: true })
    writeFileSync(`${OUT}-見本.pdf`, pdf)
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    const { count, boxes } = pdfPages(pdf)
    expect(count).toBe(10)
    expect(new Set(boxes)).toEqual(new Set(['0 0 960 540']))
  }
  await h.emulateMedia({ media: 'screen', colorScheme: 'light' })
  await h.evaluate(() => {
    document.querySelector('[data-slides-print]')?.remove()
    document.querySelector('[data-slides-print-page]')?.remove()
    document.body.classList.remove('slides-printing')
  })

  // 外への通信は無い（同じオリジンだけ）。
  for (const url of requests) {
    const u = new URL(url)
    if (u.protocol === 'blob:' || u.protocol === 'data:') continue
    expect(u.origin).toBe(new URL(REAL).origin)
  }
  expect(haruka.external).toEqual([])

  // 公開リンクの画面には、書き出しが無い。
  const meta = await api<{ metaRev: number }>(ume.page, 'GET', `/api/artifacts/${id}`)
  const link = await api<{ url: string }>(ume.page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: meta.json.metaRev,
    subject: { type: 'link' },
  })
  expect(link.status, JSON.stringify(link.json)).toBe(201)
  const visitor = await browser.newContext({ locale: 'ja-JP' })
  const pub = await visitor.newPage()
  await pub.goto(link.json.url.replace(/^https?:\/\/[^/]+/, REAL))
  await expect(pub.getByTestId('slide-picture').first()).toBeVisible({ timeout: 20_000 })
  await expect(pub.getByText(/PDF に印刷/)).toHaveCount(0)
  await expect(pub.getByRole('button', { name: 'そのほかの操作' })).toHaveCount(0)
  await visitor.close()

  expect((await api(ume.page, 'DELETE', `/api/artifacts/${id}`)).status).toBeLessThan(300)
  for (const side of [ume, haruka]) expect(side.problems).toEqual([])
  for (const side of [ume, haruka]) await side.context.close()
})
