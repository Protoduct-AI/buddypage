// T2a-7: 本物の Worker（本物の部屋・D1・R2。手元の workerd、2つ目のサーバー 8798）で、文書の画像を見る。
// 道具の帯から選んで上げる・貼り付けで上げる → 本文に出る（その文書の添付の経路から読む）。スクリプト入りの SVG は
// 断られ、何も動かない。複製した写しと、公開リンクにも画像が出る。写真は IMAGE_SCREENSHOTS にフォルダを渡したときだけ。
// T2b-5: 上げた直後の取り消し、代替の文字を直す（読み上げの名前に出る）、画像の一覧から使っていない画像を取り消す、
// 版に入っている画像は取り消せない。
import { type Browser, expect, type Page, test } from '@playwright/test'

import { keepFormatBarOpen } from './fixtures/doc-api'
import { REAL } from './fixtures/ports'
const OWNER = { email: 'ume@local.invalid', name: 'うめ' }
const SHOTS = process.env.IMAGE_SCREENSHOTS

test.use({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })

async function signIn(browser: Browser) {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  await keepFormatBarOpen(context)
  const page = await context.newPage()
  const problems: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('dialog', (d) => {
    problems.push(`dialog: ${d.message()}`)
    void d.dismiss()
  })
  page.on('console', (msg) => {
    // 断られた上げ（415）と、断られる取り消し（409。T2b-5）は、わざと起こす。
    if (msg.type() === 'error' && !/status of (403|404|409|415)\b/.test(msg.text())) problems.push(msg.text())
  })
  await page.goto(
    `${REAL}/__local/login?as=${encodeURIComponent(OWNER.email)}&name=${encodeURIComponent(OWNER.name)}&to=/`,
  )
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return { context, page, problems }
}

const body = (page: Page) => page.getByRole('textbox', { name: '本文' })
const toolbar = (page: Page) => page.getByRole('toolbar', { name: '文書の道具' })
/** 本文の中の画像で、読み込めたもの（幅が取れたもの）の数。 */
const loadedImages = (page: Page, scope = '.doc-editor') =>
  page.evaluate(
    (sel) =>
      [...document.querySelectorAll<HTMLImageElement>(`${sel} figure.doc-image img`)].filter(
        (img) => img.complete && img.naturalWidth > 0,
      ).length,
    scope,
  )

/** 本文の画像が指す添付の ID（並べ替えたもの）。 */
const imageIds = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.doc-editor figure.doc-image')]
      .map((f) => f.dataset.attachment ?? '')
      .sort(),
  )

/** 画面の中で、色の帯の PNG を作る（本物の画像。`label` の字を描く）。 */
async function makePng(page: Page, color: string, label: string): Promise<Buffer> {
  const dataUrl = await page.evaluate(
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
      return canvas.toDataURL('image/png')
    },
    [color, label] as const,
  )
  return Buffer.from(dataUrl.split(',')[1]!, 'base64')
}

const SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__pwned=1"><script>window.__pwned=2;alert(1)</script><rect width="9" height="9"/></svg>',
)

test('images: add from the toolbar and by pasting, refuse a script SVG, and show them in a duplicate and a public link', async ({
  browser,
}) => {
  const a = await signIn(browser)
  const created = await a.page.evaluate(async () => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: '画像の確かめ' }),
    })
    return (await res.json()) as { id: string }
  })
  await a.page.goto(`${REAL}/d/${created.id}`)
  await expect(body(a.page)).toBeEditable()
  await body(a.page).focus()
  await a.page.keyboard.type('在庫の写真です。')
  await a.page.keyboard.press('Enter')

  // 1) 道具の帯の「画像」→ ファイルを選ぶ → 本文に出る。
  const first = await makePng(a.page, '#1f6feb', 'Picked 1')
  const chooser = a.page.waitForEvent('filechooser')
  await toolbar(a.page).getByRole('button', { name: '画像', exact: true }).click()
  await (await chooser).setFiles({ name: '在庫の写真.png', mimeType: 'image/png', buffer: first })
  await expect.poll(() => loadedImages(a.page), { timeout: 10_000 }).toBe(1)
  const firstImg = a.page.locator('.doc-editor figure.doc-image img').first()
  await expect(firstImg).toHaveAttribute('alt', '在庫の写真')
  const src = (await firstImg.getAttribute('src')) as string
  expect(src).toMatch(new RegExp(`^/api/artifacts/${created.id}/attachments/[0-9a-f]{32}$`))
  // 画像の答え: 確かめた種類、sandbox の CSP、ほかのサイトに貼らせない。
  const headers = await a.page.evaluate(async (url) => {
    const res = await fetch(url)
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      csp: res.headers.get('content-security-policy'),
      corp: res.headers.get('cross-origin-resource-policy'),
      nosniff: res.headers.get('x-content-type-options'),
    }
  }, src)
  expect(headers).toEqual({
    status: 200,
    type: 'image/png',
    csp: "default-src 'none'; sandbox; frame-ancestors 'none'",
    corp: 'same-origin',
    nosniff: 'nosniff',
  })

  // 2) 貼り付け（クリップボードの画像のファイル）→ 2つ目の画像。
  await body(a.page).focus()
  await a.page.keyboard.press('End')
  const second = await makePng(a.page, '#2da44e', 'Pasted 2')
  await a.page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
    const target = document.querySelector('.doc-editor .ProseMirror') as HTMLElement
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, second.toString('base64'))
  await expect.poll(() => loadedImages(a.page), { timeout: 10_000 }).toBe(2)
  const originalIds = await imageIds(a.page)
  expect(originalIds.length).toBe(2)
  // 打った字は消えない（画像は、選んだ範囲を置き換えず、段落を割らずに入る）。
  await expect(a.page.locator('.doc-editor .ProseMirror p', { hasText: '在庫の写真です。' })).toHaveCount(1)
  if (SHOTS) await a.page.screenshot({ path: `${SHOTS}/T2a-7_01_文書の画像.png` })

  // 3) スクリプト入りの SVG: 選んでも上げない（画面で止める）。経路に直に送っても 415。何も動かない。
  const svgChooser = a.page.waitForEvent('filechooser')
  await toolbar(a.page).getByRole('button', { name: '画像', exact: true }).click()
  await (await svgChooser).setFiles({ name: 'evil.svg', mimeType: 'image/svg+xml', buffer: SVG })
  await expect(a.page.getByText('この種類のファイルは入れられません。', { exact: false })).toBeVisible()
  if (SHOTS) {
    await a.page.waitForTimeout(600) // 知らせが出きってから撮る
    await a.page.screenshot({ path: `${SHOTS}/T2a-7_02_SVGを断る.png` })
  }
  const direct = await a.page.evaluate(
    async ([id, svg]) => {
      const res = await fetch(`/api/artifacts/${id}/attachments`, {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: new TextEncoder().encode(svg),
      })
      return res.status
    },
    [created.id, SVG.toString()] as const,
  )
  expect(direct).toBe(415)
  expect(await a.page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? null)).toBe(null)
  expect(await a.page.locator('.doc-editor figure.doc-image').count()).toBe(2)

  // 4) 複製した写し: 画像が写る（写しの添付の経路から読む）。
  const copy = await a.page.evaluate(async (id) => {
    const res = await fetch(`/api/artifacts/${id}/duplicate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return { status: res.status, id: ((await res.json()) as { id: string }).id }
  }, created.id)
  expect(copy.status).toBe(201)
  await a.page.goto(`${REAL}/d/${copy.id}`)
  await expect(body(a.page)).toBeEditable()
  await expect.poll(() => loadedImages(a.page), { timeout: 10_000 }).toBe(2)
  // 同じ添付の ID のまま、写しの経路から読む。
  expect(await imageIds(a.page)).toEqual(originalIds)
  const copySrcs = await a.page.evaluate(() =>
    [...document.querySelectorAll('.doc-editor figure.doc-image img')].map((img) => img.getAttribute('src')),
  )
  for (const s of copySrcs) expect(s?.startsWith(`/api/artifacts/${copy.id}/attachments/`)).toBe(true)

  // 5) 公開リンク（最新の版）: 版の添付だけを、リンクの経路から読む。
  const link = await a.page.evaluate(async (id) => {
    const meta = (await (await fetch(`/api/artifacts/${id}`)).json()) as { metaRev: number }
    const res = await fetch(`/api/artifacts/${id}/shares`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metaRev: meta.metaRev, subject: { type: 'link' } }),
    })
    return { status: res.status, url: ((await res.json()) as { url: string }).url }
  }, created.id)
  expect(link.status).toBe(201)
  // T2b-8: 新しい形のリンクは `/s#<印>`。ページ・中身・画像のどの要求の道にも、Referer にも、印が出ない。
  expect(link.url).toMatch(/\/s#[A-Za-z0-9_-]{43}$/)
  const token = link.url.split('#')[1] as string
  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 900 } })
  const seen: { url: string; referer: string; header: string | null }[] = []
  visitor.on('request', (request) => {
    const headers = request.headers()
    // `#` の後ろは、ブラウザーの外に出ない（要求に入らない）。Playwright が控える URL からは外して見る。
    seen.push({
      url: request.url().split('#')[0] as string,
      referer: headers.referer ?? '',
      header: headers['x-link-token'] ?? null,
    })
  })
  const pub = await visitor.newPage()
  await pub.goto(link.url.replace(/^https?:\/\/[^/]+/, REAL))
  await expect(pub.getByRole('heading', { level: 1, name: '画像の確かめ' })).toBeVisible()
  await expect.poll(() => loadedImages(pub, '[data-slot="public-body"]'), { timeout: 10_000 }).toBe(2)
  const pubSrc = await pub.locator('[data-slot="public-body"] figure.doc-image img').first().getAttribute('src')
  expect(pubSrc).toMatch(/^\/s\/~\/f\/v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  expect(seen.some((r) => r.url.endsWith('/s/~/content'))).toBe(true)
  expect(seen.filter((r) => r.url.includes('/s/~/f/')).length).toBeGreaterThanOrEqual(2)
  for (const r of seen) {
    expect(r.url).not.toContain(token)
    expect(r.referer).not.toContain(token)
  }
  // 印は、中身の要求のヘッダーだけで送る。
  expect(seen.filter((r) => r.header !== null).map((r) => new URL(r.url).pathname)).toEqual(['/s/~/content'])
  if (SHOTS) await pub.screenshot({ path: `${SHOTS}/T2a-7_03_公開リンクの画像.png` })

  expect(a.problems).toEqual([])
  await visitor.close()
  await a.context.close()
})

test('T2b-5: undo a fresh upload, fix the alt text (read aloud), and remove unused images from the list; a version keeps its image', async ({
  browser,
}) => {
  const a = await signIn(browser)
  const created = await a.page.evaluate(async () => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: '画像の仕上げ' }),
    })
    return (await res.json()) as { id: string }
  })
  await a.page.goto(`${REAL}/d/${created.id}`)
  await expect(body(a.page)).toBeEditable()
  await body(a.page).focus()
  await a.page.keyboard.type('画像の仕上げの確かめです。')
  await a.page.keyboard.press('Enter')
  const pick = async (buffer: Buffer, name: string) => {
    const chooser = a.page.waitForEvent('filechooser')
    await toolbar(a.page).getByRole('button', { name: '画像', exact: true }).click()
    await (await chooser).setFiles({ name, mimeType: 'image/png', buffer })
  }
  const status = (url: string) => a.page.evaluate(async (u) => (await fetch(u)).status, url)
  /** 本文の画像を1つ選んで（浮く帯に「代替の文字」が出るまで待つ）、Backspace で本文から外す。 */
  const takeOutImage = async () => {
    // 入れた直後は、画面が画像の位置を描き直している間にクリックが届くことがあるので、帯が出るまで選び直す。
    await expect(async () => {
      await a.page.locator('.doc-editor figure.doc-image img').first().click()
      await expect(
        a.page.getByRole('toolbar', { name: '選んだ文字の道具' }).getByRole('button', { name: '代替の文字' }),
      ).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 10_000 })
    await a.page.keyboard.press('Backspace')
    await expect(a.page.locator('.doc-editor figure.doc-image')).toHaveCount(0)
  }

  // 1) 間違えて上げた画像: 知らせの「取り消す」で、本文から外れ、上げた画像も取れなくなる。
  await pick(await makePng(a.page, '#cf222e', 'Wrong'), '間違い.png')
  await expect.poll(() => loadedImages(a.page), { timeout: 10_000 }).toBe(1)
  const wrongSrc = (await a.page.locator('.doc-editor figure.doc-image img').first().getAttribute('src')) as string
  const toast = a.page.locator('[data-sonner-toast]', { hasText: '画像を入れました' })
  await expect(toast).toBeVisible()
  if (SHOTS) {
    await a.page.waitForTimeout(600) // 窓と知らせが出きってから撮る
    await a.page.screenshot({ path: `${SHOTS}/T2b-5_01_上げた直後の取り消し.png` })
  }
  await toast.getByRole('button', { name: '取り消す' }).click()
  await expect(a.page.locator('[data-sonner-toast]', { hasText: '画像を取り消しました' })).toBeVisible({
    timeout: 10_000,
  })
  await expect(a.page.locator('.doc-editor figure.doc-image')).toHaveCount(0)
  expect(await status(wrongSrc)).toBe(404)

  // 2) 代替の文字を直す: 画像を選ぶ → 浮く帯の「代替の文字」→ 保存。読み上げの名前（img の名前）に出る。
  await body(a.page).focus()
  await a.page.keyboard.press('End')
  await pick(await makePng(a.page, '#1f6feb', 'Chart'), 'IMG_0001.png')
  await expect.poll(() => loadedImages(a.page), { timeout: 10_000 }).toBe(1)
  await expect(a.page.getByRole('img', { name: 'IMG_0001' })).toBeVisible()
  await a.page.locator('.doc-editor figure.doc-image img').first().click()
  const bubble = a.page.getByRole('toolbar', { name: '選んだ文字の道具' })
  await expect(bubble.getByRole('button', { name: '代替の文字' })).toBeVisible()
  await expect(bubble.getByRole('button', { name: '太字' })).toHaveCount(0)
  await bubble.getByRole('button', { name: '代替の文字' }).click()
  const input = a.page.getByTestId('image-alt-input')
  await expect(input).toHaveValue('IMG_0001')
  await input.fill('4月の売上のグラフ')
  if (SHOTS) {
    await a.page.waitForTimeout(600) // 窓と知らせが出きってから撮る
    await a.page.screenshot({ path: `${SHOTS}/T2b-5_02_代替の文字.png` })
  }
  await a.page.getByRole('button', { name: '保存' }).click()
  await expect(a.page.getByRole('img', { name: '4月の売上のグラフ' })).toBeVisible()
  await expect(a.page.getByTestId('image-alt-popover')).toHaveCount(0)
  // 部屋にも届いている（読み直しても同じ）。
  await a.page.reload()
  await expect(a.page.getByRole('img', { name: '4月の売上のグラフ' })).toBeVisible({ timeout: 10_000 })
  const chartSrc = (await a.page.locator('.doc-editor figure.doc-image img').first().getAttribute('src')) as string
  const chartId = chartSrc.split('/').at(-1) as string

  // 3) 版を保存する（グラフが入る）。グラフを本文から外す。使っていない画像を1つ上げて、本文からも外す。
  const saved = await a.page.evaluate(async (id) => {
    const res = await fetch(`/api/artifacts/${id}/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    return res.status
  }, created.id)
  expect(saved).toBe(201)
  await expect(body(a.page)).toBeEditable()
  await takeOutImage()
  await body(a.page).focus()
  await pick(await makePng(a.page, '#8250df', 'Unused'), '使わない.png')
  await expect.poll(() => loadedImages(a.page), { timeout: 10_000 }).toBe(1)
  await takeOutImage()

  // 4) 画像の一覧: グラフは「保存した版に入っています」（取り消せない）、もう1つは「使っていません」。
  await toolbar(a.page).getByRole('button', { name: '画像の一覧' }).click()
  const list = a.page.getByTestId('doc-image-list')
  await expect(list).toBeVisible()
  const items = list.getByTestId('doc-image-item')
  await expect(items).toHaveCount(2, { timeout: 10_000 })
  await expect(list.locator(`[data-attachment="${chartId}"]`)).toContainText('保存した版に入っています')
  await expect(list.locator(`[data-attachment="${chartId}"]`).getByRole('button')).toHaveCount(0)
  // 部屋が外した変更を受けるまで、少し待って読み直す（一覧は開いた時点の答え）。
  await expect(list.getByText('使っていません')).toBeVisible()
  if (SHOTS) {
    await a.page.waitForTimeout(600) // 窓と知らせが出きってから撮る
    await a.page.screenshot({ path: `${SHOTS}/T2b-5_03_画像の一覧.png` })
  }
  await list.getByTestId('doc-image-cleanup').click()
  const confirm = a.page.getByRole('alertdialog')
  await expect(confirm).toContainText('使っていない画像を 1 枚取り消しますか？')
  if (SHOTS) {
    await a.page.waitForTimeout(600) // 窓と知らせが出きってから撮る
    await a.page.screenshot({ path: `${SHOTS}/T2b-5_04_まとめて取り消す.png` })
  }
  await confirm.getByRole('button', { name: '取り消す' }).click()
  await expect(items).toHaveCount(1, { timeout: 10_000 })
  await expect(list.getByTestId('doc-image-cleanup')).toHaveCount(0)
  await a.page.keyboard.press('Escape')

  // 5) 版の画像は、経路に直に頼んでも取り消せない（409）。グラフは取れたまま。
  const refused = await a.page.evaluate(
    async ([id, ref]) => {
      const res = await fetch(`/api/artifacts/${id}/attachments/${ref}`, { method: 'DELETE' })
      return { status: res.status, error: ((await res.json()) as { error: string }).error }
    },
    [created.id, chartId] as const,
  )
  expect(refused).toEqual({ status: 409, error: 'attachment_in_version' })
  expect(await status(chartSrc)).toBe(200)

  expect(a.problems).toEqual([])
  await a.context.close()
})

// 2026-12-06 の不具合: 何枚かまとめて選ぶと、カーソルの所に順番どおりに入らず、1枚おきの段落の後ろに散った。
test('several images chosen at once go together at the cursor, in the chosen order; a refused one is skipped', async ({
  browser,
}) => {
  const a = await signIn(browser)
  const created = await a.page.evaluate(async () => {
    const res = await fetch('/api/artifacts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: 'まとめて画像' }),
    })
    return (await res.json()) as { id: string }
  })
  await a.page.goto(`${REAL}/d/${created.id}`)
  await expect(body(a.page)).toBeEditable()
  await body(a.page).focus()
  for (const [i, line] of ['一の段落', '二の段落', '三の段落', '四の段落'].entries()) {
    if (i > 0) await a.page.keyboard.press('Enter')
    await a.page.keyboard.type(line)
  }
  // カーソルを「一の段落」の終わりに置く。
  await a.page.locator('.doc-editor .ProseMirror p', { hasText: '一の段落' }).click()
  await a.page.keyboard.press('End')

  const files = []
  for (let i = 1; i <= 7; i++) {
    files.push({ name: `写真${i}.png`, mimeType: 'image/png', buffer: await makePng(a.page, '#1f6feb', `No.${i}`) })
    // 4枚めの後ろに、断られる1枚（スクリプト入りの SVG）を混ぜる。
    if (i === 4) files.push({ name: 'evil.svg', mimeType: 'image/svg+xml', buffer: SVG })
  }
  const chooser = a.page.waitForEvent('filechooser')
  await toolbar(a.page).getByRole('button', { name: '画像', exact: true }).click()
  await (await chooser).setFiles(files)
  await expect.poll(() => loadedImages(a.page), { timeout: 30_000 }).toBe(7)

  const order = await a.page.evaluate(() =>
    [...document.querySelectorAll('.doc-editor .ProseMirror > *')].map((el) =>
      el.matches('figure.doc-image') ? `[${el.querySelector('img')?.getAttribute('alt')}]` : (el.textContent ?? ''),
    ),
  )
  expect(order.filter((s) => s !== '')).toEqual([
    '一の段落',
    '[写真1]',
    '[写真2]',
    '[写真3]',
    '[写真4]',
    '[写真5]',
    '[写真6]',
    '[写真7]',
    '二の段落',
    '三の段落',
    '四の段落',
  ])
  expect(a.problems).toEqual([])
  await a.context.close()
})
