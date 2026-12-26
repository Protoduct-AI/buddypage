// T2b-10: 文書の書き出し（Markdown・Word・PDF）を、本物の Worker（本物の部屋・D1・R2。2つ目のサーバー）で通して確かめる。
// - 閲覧の人が、上の帯の「…」から書き出せる。書き出しの部品（docx・fflate）は、押した時にだけ読み込む。
// - 作るのはブラウザーの中。読みに行くのは同じオリジンの名前と画像の API だけ（外への通信が無い）。
// - 画像・表・タブ・チップが入る。共有を外した人のメンションは、名前を出さずに「見られない人」。人の ID は書かない。
// - PDF は印刷の見た目（print.css）で、紙は白地。公開リンクの画面には、書き出しが無い。
// 書き出したファイルと PDF の絵は test-results/t2b10-*（報告に使う）。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import { api, HARUKA, MIO, REAL, share, signIn, UME } from './fixtures/board'
import { openFormatBar } from './fixtures/doc-api'

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const tabsNav = (page: Page) => page.getByRole('navigation', { name: '文書のタブ' })
const OUT = 'test-results/t2b10'

/** 画面の中で PNG を作る。 */
async function makePng(page: Page, color: string, label: string): Promise<string> {
  return page.evaluate(
    ([c, text]) => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 200
      const g = canvas.getContext('2d') as CanvasRenderingContext2D
      g.fillStyle = c
      g.fillRect(0, 0, 480, 200)
      g.fillStyle = '#ffffff'
      g.font = 'bold 40px sans-serif'
      g.fillText(text, 32, 115)
      return canvas.toDataURL('image/png').split(',')[1] as string
    },
    [color, label] as const,
  )
}

async function pasteImage(page: Page, b64: string) {
  await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0))
    const dt = new DataTransfer()
    dt.items.add(new File([bytes], '在庫の表.png', { type: 'image/png' }))
    const target = document.querySelector('.doc-editor .ProseMirror') as HTMLElement
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, b64)
}

/** 「…」→ 書き出しの項目を押す。 */
async function exportVia(page: Page, name: string) {
  await page.getByRole('button', { name: 'そのほかの操作' }).click()
  const item = page.getByRole('menuitem', { name })
  await expect(item).toBeEnabled()
  await item.click()
}

function unzipText(file: string, entry: string): string {
  return execFileSync('unzip', ['-p', file, entry], { encoding: 'utf8' })
}
function unzipList(file: string): string {
  return execFileSync('unzip', ['-l', file], { encoding: 'utf8' })
}

test('閲覧の人が、画像・表・タブ・チップ入りの文書を Markdown・Word・PDF に書き出す', async ({ browser }) => {
  test.setTimeout(180_000)
  mkdirSync(OUT, { recursive: true })
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const mio = await signIn(browser, MIO)
  const created = await api<{ id: string }>(ume.page, 'POST', '/api/artifacts', {
    kind: 'doc',
    title: '書き出しの見本',
  })
  expect(created.status).toBe(201)
  const id = created.json.id
  await share(ume.page, id, HARUKA, 'viewer')
  await share(ume.page, id, MIO, 'viewer')

  // 持ち主が書く: 見出し、太字、箇条書き、チェックリスト、引用、メンション（はるか・みお）、日付、表、画像、2つ目のタブ。
  const p = ume.page
  await p.goto(`${REAL}/d/${id}`)
  await expect(body(p)).toBeEditable()
  await body(p).focus()
  await p.keyboard.type('## 今週のまとめ')
  await p.keyboard.press('Enter')
  await p.keyboard.type('売上は **好調** でした。担当 ')
  await p.keyboard.type('@は')
  await p.getByRole('option', { name: /はるか/ }).click()
  await p.keyboard.type('、相談 ')
  await p.keyboard.type('@み')
  await p.getByRole('option', { name: /みお/ }).click()
  await p.keyboard.type('、締切 @')
  await p.getByRole('option', { name: /明日/ }).click()
  await p.keyboard.press('Enter')
  await p.keyboard.type('- 在庫を数える')
  await p.keyboard.press('Enter')
  await p.keyboard.type('棚を拭く')
  await p.keyboard.press('Enter')
  await p.keyboard.press('Enter')
  await p.keyboard.type('[ ] 発注する')
  await p.keyboard.press('Enter')
  await p.keyboard.press('Enter')
  await p.keyboard.type('> 引用の文')
  await p.keyboard.press('Enter')
  await p.keyboard.press('Enter')
  // 表（道具の帯。既定で閉じているので、上の帯の「書式の道具」で開く）。
  await openFormatBar(p)
  await p.getByRole('toolbar', { name: '文書の道具' }).getByRole('button', { name: '表', exact: true }).click()
  await p.getByRole('menuitem', { name: '表を入れる（3行3列）' }).click()
  // セルは押して選ぶ（重いときに Tab の移りが遅れて、字が前のセルに入らないように）。
  const cell = (i: number) => p.locator('.doc-editor table :is(th, td)').nth(i)
  await expect(cell(8)).toBeVisible()
  for (const [i, text] of [
    [0, '品名'],
    [1, '数'],
    [3, 'りんご'],
    [4, '12'],
  ] as const) {
    await cell(i).click()
    await p.keyboard.type(text)
    await expect(cell(i)).toHaveText(text)
  }
  // 画像（貼り付け）。
  await p.locator('.doc-editor .ProseMirror > p').first().click()
  await p.keyboard.press('End')
  await pasteImage(p, await makePng(p, '#1f6feb', 'Stock 12'))
  await expect
    .poll(
      () =>
        p
          .locator('.doc-editor figure.doc-image img')
          .evaluateAll((els) => els.filter((e) => (e as HTMLImageElement).naturalWidth > 0).length),
      {
        timeout: 10_000,
      },
    )
    .toBe(1)
  // 2つ目のタブ。
  await tabsNav(p).getByRole('button', { name: 'タブを足す' }).click()
  const name = p.getByRole('textbox', { name: 'タブの名前' })
  await name.fill('付録')
  await name.press('Enter')
  await body(p).click()
  await p.keyboard.type('付録の本文')
  // 部屋に届くのを待つ（閲覧の人の画面に出るまで）。
  const h = haruka.page
  await h.goto(`${REAL}/d/${id}`)
  await expect(tabsNav(h).getByRole('button', { name: '付録', exact: true })).toBeVisible()
  await expect(h.locator('.doc-editor table')).toHaveCount(1)

  // みおの共有を外す（その後の書き出しでは、みおの名前を出さない）。
  const shares = await api<{ items: { id: string; subject: { type: string; name?: string } }[] }>(
    p,
    'GET',
    `/api/artifacts/${id}/shares`,
  )
  const mioShare = shares.json.items.find((s) => s.subject.type === 'user' && s.subject.name === 'みお')?.id
  expect(mioShare).toBeTruthy()
  const meta = await api<{ metaRev: number }>(p, 'GET', `/api/artifacts/${id}`)
  expect((await api(p, 'DELETE', `/api/shares/${mioShare}?metaRev=${meta.json.metaRev}`)).status).toBeLessThan(300)
  const mioId = (await api<{ user: { id: string } }>(mio.page, 'GET', '/api/me')).json.user.id
  const harukaId = (await api<{ user: { id: string } }>(h, 'GET', '/api/me')).json.user.id

  // 閲覧の人（はるか）が書き出す。押すまで、書き出しの部品は読み込まない。
  await h.reload()
  await expect(h.locator('.doc-editor')).toBeVisible()
  const scripts: string[] = []
  h.on('request', (r) => {
    if (r.resourceType() === 'script') scripts.push(new URL(r.url()).pathname)
  })
  const before = await h.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))
  const exportChunk = (names: string[]) => names.filter((n) => /\/assets\/run-[^/]+\.js$/.test(n))
  expect(exportChunk(before)).toEqual([])
  const requests: string[] = []
  h.on('request', (r) => requests.push(r.url()))

  // 「…」の中の書き出しの項目（報告の絵）。
  await h.getByRole('button', { name: 'そのほかの操作' }).click()
  await expect(h.getByRole('menuitem', { name: 'Word で書き出す' })).toBeVisible()
  await h.waitForTimeout(400) // 開く動きが終わってから
  await h.screenshot({ path: `${OUT}-menu.png` })
  await h.keyboard.press('Escape')

  // Word
  const [docxDl] = await Promise.all([h.waitForEvent('download'), exportVia(h, 'Word で書き出す')])
  expect(docxDl.suggestedFilename()).toBe('書き出しの見本.docx')
  const docxPath = `${OUT}-見本.docx`
  await docxDl.saveAs(docxPath)
  await expect(h.getByText('書き出しました: 書き出しの見本.docx')).toBeVisible()
  expect(exportChunk(scripts).length).toBe(1)
  const xml = unzipText(docxPath, 'word/document.xml')
  for (const text of [
    '書き出しの見本',
    '今週のまとめ',
    '好調',
    '@はるか',
    '@見られない人',
    '在庫を数える',
    '☐ ',
    '引用の文',
    'りんご',
    '付録',
    '付録の本文',
  ]) {
    expect(xml).toContain(text)
  }
  expect(xml).toContain('<w:tbl>')
  expect(xml).toContain('<w:pageBreakBefore/>')
  expect(xml).not.toContain('みお')
  expect(xml).not.toContain(mioId)
  expect(xml).not.toContain(harukaId)
  expect(unzipList(docxPath)).toMatch(/word\/media\/image1\.png/)

  // Markdown（画像があるので zip）
  const [mdDl] = await Promise.all([h.waitForEvent('download'), exportVia(h, 'Markdown で書き出す')])
  expect(mdDl.suggestedFilename()).toBe('書き出しの見本.zip')
  const zipPath = `${OUT}-見本.zip`
  await mdDl.saveAs(zipPath)
  const md = unzipText(zipPath, '*.md') // Mac の unzip は UTF-8 の名前を表に出せないので、形で選ぶ（名前は UTF-8 の印つき）
  expect(md).toContain('# 書き出しの見本')
  expect(md).toContain('## 今週のまとめ')
  expect(md).toContain('@はるか')
  expect(md).toContain('@見られない人')
  expect(md).toContain('# 付録')
  expect(md).toMatch(/\| 品名 \| 数 \|/)
  expect(md).toMatch(/!\[[^\]]*\]\(images\/1\.png\)/)
  expect(md).not.toContain('person:')
  expect(md).not.toContain(mioId)
  expect(md).not.toContain('attachment:')
  expect(unzipList(zipPath)).toContain('images/1.png')

  // PDF: 印刷の画面の代わりに、印刷用の中身を受け取り、Chromium の PDF にする（印刷の見た目で）。
  await h.evaluate(() => {
    const w = window as unknown as { __printed: string | null; __title: string }
    w.__printed = null
    window.print = () => {
      w.__printed = document.querySelector('[data-export-print]')?.outerHTML ?? null
      w.__title = document.title
      window.dispatchEvent(new Event('afterprint'))
    }
  })
  await exportVia(h, 'PDF に印刷する')
  await expect
    .poll(() => h.evaluate(() => (window as unknown as { __printed: string | null }).__printed !== null))
    .toBe(true)
  const printed = await h.evaluate(() => {
    const w = window as unknown as { __printed: string; __title: string }
    return { __printed: w.__printed, __title: w.__title }
  })
  expect(printed.__title).toBe('書き出しの見本')
  expect(printed.__printed).not.toContain('<script')
  expect(printed.__printed).not.toContain('みお')
  // 片付いている（印刷用の中身は、ページに残らない。題を戻すことは単体テストで見る）。
  await expect(h.locator('[data-export-print]')).toHaveCount(0)
  // 印刷の見た目で PDF に（暗い画面の設定でも、紙は白）。
  await h.emulateMedia({ colorScheme: 'dark' })
  await h.evaluate((html) => {
    document.body.insertAdjacentHTML('beforeend', html)
    document.body.classList.add('export-printing')
  }, printed.__printed)
  const pdf = await h.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
  writeFileSync(`${OUT}-見本.pdf`, pdf)
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  const paper = await h.evaluate(async () => {
    const el = document.querySelector('[data-export-print]') as HTMLElement
    return { onScreen: getComputedStyle(el).display }
  })
  // 画面では、印刷用の中身は出ない。
  expect(paper.onScreen).toBe('none')
  await h.emulateMedia({ media: 'print' })
  const printLook = await h.evaluate(() => {
    const el = document.querySelector('[data-export-print]') as HTMLElement
    const app = document.querySelector('#root') ?? document.body.firstElementChild
    return {
      display: getComputedStyle(el).display,
      color: getComputedStyle(el).color,
      background: getComputedStyle(el).backgroundColor,
      appHidden: app ? getComputedStyle(app as HTMLElement).display === 'none' : true,
    }
  })
  expect(printLook).toEqual({
    display: 'block',
    color: 'rgb(17, 17, 17)',
    background: 'rgb(255, 255, 255)',
    appHidden: true,
  })
  await h.emulateMedia({ media: 'screen', colorScheme: 'light' })
  await h.evaluate(() => {
    document.querySelector('[data-export-print]')?.remove()
    document.body.classList.remove('export-printing')
  })

  // 外への通信は無い（同じオリジンだけ）。
  for (const url of requests) {
    const u = new URL(url)
    if (u.protocol === 'blob:' || u.protocol === 'data:') continue
    expect(u.origin).toBe(new URL(REAL).origin)
  }
  expect(haruka.external).toEqual([])

  // 公開リンクの画面には、書き出しが無い。
  const link = await p.evaluate(async (docId) => {
    const m = (await (await fetch(`/api/artifacts/${docId}`)).json()) as { metaRev: number }
    const res = await fetch(`/api/artifacts/${docId}/shares`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metaRev: m.metaRev, subject: { type: 'link' } }),
    })
    return (await res.json()) as { url: string }
  }, id)
  const visitor = await browser.newContext({ locale: 'ja-JP' })
  const pub = await visitor.newPage()
  await pub.goto(link.url.replace(/^https?:\/\/[^/]+/, REAL))
  await expect(pub.getByRole('heading', { level: 1, name: '書き出しの見本' })).toBeVisible()
  await expect(pub.getByText(/書き出す|Word で|Markdown で|PDF に/)).toHaveCount(0)
  await visitor.close()

  // 後始末: 見本の文書をごみ箱へ（はるかへのメンションの知らせを、ほかのテスト（mentions-real）に残さない）。
  expect((await api(p, 'DELETE', `/api/artifacts/${id}`)).status).toBeLessThan(300)
  await expect
    .poll(async () => {
      const res = await api<{ items: { type: string }[] }>(h, 'GET', '/api/notifications')
      return res.json.items.filter((n) => n.type.startsWith('mention.')).length
    })
    .toBe(0)

  for (const side of [ume, haruka, mio]) expect(side.problems).toEqual([])
  for (const side of [ume, haruka, mio]) await side.context.close()
  // 読んだ形の確かめに使ったファイル（報告に使う。テストの外には出さない）。
  expect(readFileSync(docxPath).subarray(0, 2).toString()).toBe('PK')
})
