// TP-4: ページの画面（本物の部屋・D1 の2つ目のサーバーと、本物の中身の Worker の4つ目のサーバー。SPEC v07 4.7 の TP-4 の判定）。
// - 2人が同時にソースを直して、文字が消えない。エージェントの書き換え（page_edit と同じ HTTP の経路）が、ソースと絵に出る。
// - 読むだけの人はソースを直せない。CSP で変わるのは frame-src の1項目だけ（中身のオリジン1つ）。
// - 文書から画面の中の移動でページを開いても描ける。その逆で、文書の画面の動きが変わらない（3b 章の V4）。
// - 枠の守り: 1回渡し、移動したら捨てる、リンクの確かめ、エラーの引き出し、応答しない枠の見張り（4.1、4.8 の P3）。
// - 公開リンク: 枠の上に帯と組織の名前。
// 画面の絵は test-results/tp4/（報告に使う）。
import { mkdirSync } from 'node:fs'
import { expect, type FrameLocator, type Page, test } from '@playwright/test'
import { api, HARUKA, MIO, REAL, type Side, share, signIn, UME } from './fixtures/board'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
const OUT = 'test-results/tp4'
const WIDE = { width: 1280, height: 860 }

const source = (page: Page) => page.getByRole('textbox', { name: 'ページのソース' })
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'ページの道具' })
/** 帯の「ソース」「見る」で切り替える（はじめはだれでも「見る」。両方を並べる形は無い。2026-12-06）。 */
async function toSource(page: Page) {
  await toolbar(page).getByRole('button', { name: 'ソース', exact: true }).click()
  await expect(source(page)).toBeVisible()
}
async function toView(page: Page) {
  await toolbar(page).getByRole('button', { name: '見る', exact: true }).click()
  await expect(source(page)).toHaveCount(0)
}
const shown = (page: Page): FrameLocator =>
  page.frameLocator('.page-stage iframe[data-page-frame]:not(.page-frame-pending)')

async function createPage(page: Page, src: string, title = 'ページの試し', format = 'html'): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/pages', { title, format, source: src })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.id
}

const readPage = async (page: Page, id: string) =>
  (await api<{ source: string; format: string; version: number }>(page, 'GET', `/api/pages/${id}`)).json

async function openPage(side: Side, id: string) {
  await side.page.goto(`${REAL}/p/${id}`)
  await expect(toolbar(side.page)).toBeVisible({ timeout: 20_000 })
}

async function done(...sides: Side[]) {
  for (const s of sides) {
    expect(
      s.external.filter((u) => !u.startsWith(CONTENT)),
      'no traffic to other origins',
    ).toEqual([])
    expect(s.problems).toEqual([])
  }
  for (const s of sides) await s.context.close()
}

async function shot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true })
  await page.screenshot({ path: `${OUT}/${name}.png` })
}

test('描いて、直すと描き直す。CSP は frame-src の1項目だけ。枠は sandbox だけ。作るメニューから作れる', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(150_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  // 作るメニューから: 空の HTML のページが出来て、その画面に移る。
  await p
    .getByRole('button', { name: /^ページ/ })
    .first()
    .click()
  await expect(p).toHaveURL(/\/p\/[^/]+$/)
  await expect(toolbar(p)).toBeVisible({ timeout: 20_000 })
  await expect(p.getByText('まだ中身がありません')).toBeVisible()

  const id = await createPage(p, '<h1 id="t">こんにちは</h1><p>ページの見本</p>', 'ページの見本')
  const res = await p.goto(`${REAL}/p/${id}`)
  const csp = res?.headers()['content-security-policy'] ?? ''
  expect(csp.split('; ').filter((d) => d.startsWith('frame-src'))).toEqual([`frame-src ${CONTENT}`])
  expect(csp).not.toContain("'unsafe-eval'")
  expect(csp.split('; ').find((d) => d.startsWith('script-src '))).not.toContain("'unsafe-inline'")
  await expect(shown(p).locator('#t')).toHaveText('こんにちは', { timeout: 20_000 })
  // 直せる人も、はじめは「見る」だけ。並べる札は無い。
  await expect(toolbar(p).getByRole('button', { name: '見る', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(source(p)).toHaveCount(0)
  await expect(toolbar(p).getByRole('button', { name: '両方を並べる' })).toHaveCount(0)
  const attrs = await p
    .locator('.page-stage iframe')
    .first()
    .evaluate((f) => ({
      sandbox: f.getAttribute('sandbox'),
      allow: f.getAttribute('allow'),
      referrer: f.getAttribute('referrerpolicy'),
      src: (f as HTMLIFrameElement).src.replace(/#.*$/, ''),
    }))
  expect(attrs).toEqual({ sandbox: 'allow-scripts', allow: '', referrer: 'no-referrer', src: `${CONTENT}/runner.html` })

  // ソースで直して「見る」に戻ると、今の中身で描く（枠は1つ）。
  await toSource(p)
  const field = source(p)
  await field.click()
  await p.keyboard.press('ControlOrMeta+End')
  await p.keyboard.type('<p id="added">足した段落</p>')
  await toView(p)
  await expect(shown(p).locator('#added')).toHaveText('足した段落', { timeout: 20_000 })
  await expect(p.locator('.page-stage iframe')).toHaveCount(1)
  expect((await readPage(p, id)).source).toContain('<p id="added">足した段落</p>')

  // 形を SVG に変えると、SVG として描く。
  await toolbar(p).getByRole('button', { name: '形: HTML' }).click()
  await p.getByRole('menuitemradio', { name: 'SVG' }).click()
  await expect.poll(async () => (await readPage(p, id)).format).toBe('svg')
  await toSource(p)
  await field.fill(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><text id="s" y="20">絵の字</text></svg>',
  )
  await toView(p)
  await expect(shown(p).locator('#s')).toHaveText('絵の字', { timeout: 20_000 })

  // 写真（広い・狭い、明るい・暗い）。
  await toolbar(p).getByRole('button', { name: '形: SVG' }).click()
  await p.getByRole('menuitemradio', { name: 'HTML' }).click()
  await toSource(p)
  await field.fill(
    '<style>body{font-family:sans-serif;margin:32px}h1{font-size:28px}.card{border-radius:16px;background:#f4f4f5;padding:16px;margin-top:12px}</style>' +
      '<h1 id="t">売上のまとめ</h1><div class="card">今月の売上は前の月より 12% 増えました。</div><div class="card"><a href="https://example.com/report">くわしい表</a></div>',
  )
  await toView(p)
  await expect(shown(p).locator('#t')).toHaveText('売上のまとめ', { timeout: 20_000 })
  if (browserName === 'chromium') {
    await shot(p, 'TP-4_ページ_広い_明るい')
    await p.evaluate(() => localStorage.setItem('app:color-scheme', 'dark'))
    await p.reload()
    await expect(shown(p).locator('#t')).toHaveText('売上のまとめ', { timeout: 20_000 })
    await shot(p, 'TP-4_ページ_広い_暗い')
    await p.setViewportSize({ width: 390, height: 844 })
    await expect(shown(p).locator('#t')).toBeVisible()
    await shot(p, 'TP-4_ページ_狭い_暗い')
    await p.evaluate(() => localStorage.setItem('app:color-scheme', 'light'))
    await p.reload()
    await expect(shown(p).locator('#t')).toHaveText('売上のまとめ', { timeout: 20_000 })
    await shot(p, 'TP-4_ページ_狭い_明るい')
    await toSource(p)
    await shot(p, 'TP-4_ページ_狭い_ソース')
  }
  await done(ume)
})

test('2人が同時にソースを直しても、文字が消えない。相手の変更は、ソースと絵の両方に出る', async ({ browser }) => {
  test.setTimeout(150_000)
  const haruka = await signIn(browser, HARUKA, WIDE)
  const ume = await signIn(browser, UME, WIDE)
  const id = await createPage(ume.page, '<p id="a">AAA</p>\n<p id="b">BBB</p>\n')
  await share(ume.page, id, HARUKA, 'editor')
  await openPage(ume, id)
  await openPage(haruka, id)
  await toSource(ume.page)
  await toSource(haruka.page)
  await expect(source(ume.page)).toHaveValue('<p id="a">AAA</p>\n<p id="b">BBB</p>\n')
  await expect(source(haruka.page)).toHaveValue('<p id="a">AAA</p>\n<p id="b">BBB</p>\n')

  // うめは1行め（AAA の後ろ）、はるかは2行め（BBB の後ろ）に、同時に打つ。
  const caret = async (page: Page, after: string) => {
    await source(page).click()
    await source(page).evaluate((el, a) => {
      const t = el as HTMLTextAreaElement
      const at = t.value.indexOf(a) + a.length
      t.setSelectionRange(at, at)
    }, after)
  }
  await caret(ume.page, 'AAA')
  await caret(haruka.page, 'BBB')
  await Promise.all([
    ume.page.keyboard.type('うめ1234', { delay: 15 }),
    haruka.page.keyboard.type('はるか5678', { delay: 15 }),
  ])
  const want = '<p id="a">AAAうめ1234</p>\n<p id="b">BBBはるか5678</p>\n'
  await expect(source(ume.page)).toHaveValue(want, { timeout: 15_000 })
  await expect(source(haruka.page)).toHaveValue(want, { timeout: 15_000 })
  await expect.poll(async () => (await readPage(ume.page, id)).source, { timeout: 15_000 }).toBe(want)
  // 相手のカーソル（名前の札）が出る。
  await expect(ume.page.locator('[data-testid="page-source-mirror"] [data-cursor]')).toHaveCount(1)
  // 「見る」に戻ると、絵にも2人の字が出る。
  await toView(ume.page)
  await toView(haruka.page)
  await expect(shown(ume.page).locator('#b')).toHaveText('BBBはるか5678', { timeout: 20_000 })
  await expect(shown(haruka.page).locator('#a')).toHaveText('AAAうめ1234', { timeout: 20_000 })
  await done(ume, haruka)
})

test('エージェントの書き換え（page_edit と同じ経路）が、打っている人の字を消さずに、ソースと絵に出る', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(p, '<h1 id="h">古い題</h1>\n<p id="me"></p>')
  await openPage(ume, id)
  await expect(shown(p).locator('#h')).toHaveText('古い題', { timeout: 20_000 })
  await toSource(p)
  await source(p).click()
  await source(p).evaluate((el) => {
    const t = el as HTMLTextAreaElement
    const at = t.value.indexOf('</p>')
    t.setSelectionRange(at, at)
  })
  await p.keyboard.type('人の字')
  const res = await api(p, 'POST', `/api/pages/${id}/edit`, {
    base_version: 0,
    ops: [{ op: 'replace', find: '古い題', replace: 'エージェントの題' }],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  await expect(source(p)).toHaveValue('<h1 id="h">エージェントの題</h1>\n<p id="me">人の字</p>', { timeout: 15_000 })
  await toView(p)
  await expect(shown(p).locator('#h')).toHaveText('エージェントの題', { timeout: 20_000 })
  await expect(shown(p).locator('#me')).toHaveText('人の字')
  await done(ume)
})

test('読むだけの人: 絵とソースは見られるが、ソースも形も直せない', async ({ browser }) => {
  test.setTimeout(120_000)
  const mio = await signIn(browser, MIO, WIDE)
  const ume = await signIn(browser, UME, WIDE)
  const id = await createPage(ume.page, '<p id="x">見本</p>')
  await share(ume.page, id, MIO, 'viewer')
  await openPage(mio, id)
  const p = mio.page
  await expect(shown(p).locator('#x')).toHaveText('見本', { timeout: 20_000 })
  await expect(toolbar(p).getByRole('button', { name: /^形:/ })).toHaveCount(0)
  await toSource(p)
  await expect(source(p)).toHaveValue('<p id="x">見本</p>')
  await expect(source(p)).not.toBeEditable()
  await source(p).click()
  await p.keyboard.type('書き換え')
  await p.waitForTimeout(500)
  expect((await readPage(ume.page, id)).source).toBe('<p id="x">見本</p>')
  await done(mio, ume)
})

test('文書から画面の中の移動でページを開いても描ける。戻った文書の画面は、そのまま打てる', async ({ browser }) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const page = await createPage(p, '<p id="n">移動で開いた</p>')
  const doc = await api<{ id: string }>(p, 'POST', '/api/artifacts', { kind: 'doc', title: '移動の文書' })
  expect(doc.status).toBe(201)
  await p.goto(`${REAL}/d/${doc.json.id}`)
  const body = p.getByRole('textbox', { name: /^本文/ })
  await expect(body).toBeEditable({ timeout: 20_000 })
  // 画面の中の移動（読み直さない）。
  const go = (path: string) =>
    p.evaluate((to) => {
      history.pushState({}, '', to)
      dispatchEvent(new PopStateEvent('popstate'))
    }, path)
  const loads: string[] = []
  p.on('load', () => loads.push(p.url()))
  await go(`/p/${page}`)
  await expect(shown(p).locator('#n')).toHaveText('移動で開いた', { timeout: 20_000 })
  await go(`/d/${doc.json.id}`)
  await expect(body).toBeEditable({ timeout: 20_000 })
  await body.click()
  await p.keyboard.type('戻ってから打った')
  await expect(body).toContainText('戻ってから打った')
  expect(loads).toEqual([])
  await done(ume)
})

test('枠の守り: 移動したら捨てる。リンクは確かめてから。エラーは文字で。偽りの知らせは効かない', async ({
  browser,
}) => {
  test.setTimeout(150_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const dialogs: string[] = []
  p.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  const id = await createPage(
    p,
    '<a id="l" href="https://example.com/x?y=1">外のリンク</a><button id="e" onclick="throw new Error(\'<b>こわれた</b>\')">壊す</button>',
  )
  await openPage(ume, id)
  const frame = shown(p)
  await expect(frame.locator('#l')).toBeVisible({ timeout: 20_000 })

  // リンク: 確かめの窓。やめると開かない。開くと新しいタブ（noopener）。
  await frame.locator('#l').click()
  const confirm = p.getByRole('alertdialog')
  await expect(confirm).toContainText('外のサイトを開きます: example.com')
  await expect(p.getByTestId('page-link-url')).toHaveText('https://example.com/x?y=1')
  await confirm.getByRole('button', { name: 'やめる' }).click()
  await expect(confirm).toHaveCount(0)
  expect(ume.context.pages()).toHaveLength(1)

  // エラー: 数と、文字のままの中身。
  await frame.locator('#e').click()
  const toggle = p.getByRole('button', { name: /エラー 1 件/ })
  await expect(toggle).toBeVisible()
  await toggle.click()
  await expect(p.getByRole('list', { name: 'ページのエラー' })).toContainText('<b>こわれた</b>')
  expect(await p.locator('[data-testid="page-errors"] b').count()).toBe(0)

  // 偽りの知らせ（枠の中のコードから）: 印の違う・形の違う知らせは効かない。本体に何も起きない。
  const live = p.frames().find((f) => f.url().startsWith(`${CONTENT}/runner.html`))
  expect(live).toBeTruthy()
  await live!.evaluate(() => {
    const nonce = location.hash.slice(1)
    parent.postMessage({ type: 'open_link', nonce: 'f'.repeat(32), url: 'https://evil.example/' }, '*')
    parent.postMessage({ type: 'open_link', nonce, url: 'javascript:parent.__pwned=1' }, '*')
    parent.postMessage({ type: 'error', nonce, message: { toString: 1 } }, '*')
    parent.postMessage({ type: 'html', nonce, html: '<img src=x onerror="parent.__pwned=1">' }, '*')
    try {
      ;(parent as unknown as { __pwned: number }).__pwned = 1
    } catch {}
  })
  await p.waitForTimeout(400)
  await expect(p.getByRole('alertdialog')).toHaveCount(0)
  expect(await p.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned ?? null)).toBeNull()

  // 移動: 枠の中のコードが、中身のオリジンの中で読み直す（runner をもう一度読む）→ 2回目の読み込みと、2回目の ready で
  // 捨てて理由を出す。外への移動は、本体の frame-src が止める（T2b-12 の図の枠のテストで確かめた形）。
  // （`#` だけを変える移動は、同じ文書の中なので、移動にならない。）
  await live!.evaluate(() => {
    setTimeout(() => location.reload(), 0)
  })
  await expect(p.getByRole('alert')).toContainText('このページは別の場所へ移動しようとしたので、止めました', {
    timeout: 15_000,
  })
  await expect(p.locator('.page-stage iframe')).toHaveCount(0)
  // 描き直すと、新しい枠で戻る。
  await toolbar(p).getByRole('button', { name: '描き直す', exact: true }).click()
  await expect(shown(p).locator('#l')).toBeVisible({ timeout: 20_000 })
  expect(dialogs).toEqual([])
  expect(p.url()).toBe(`${REAL}/p/${id}`)
  // 枠の中でわざと起こしたエラー（ページのコードの throw）は、Playwright が枠のエラーとして拾う。本体のエラーではない。
  ume.problems.splice(0, ume.problems.length, ...ume.problems.filter((m) => m !== 'Error: <b>こわれた</b>'))
  await done(ume)
})

test('公開リンク: 枠の上に「パスワードなどを入力しない」の帯と組織の名前。読むだけ', async ({ browser }) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(p, '<h1 id="pub">公開のページ</h1>', '公開のページ')
  const link = await p.evaluate(async (pageId) => {
    const meta = (await (await fetch(`/api/artifacts/${pageId}`)).json()) as { metaRev: number }
    const res = await fetch(`/api/artifacts/${pageId}/shares`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metaRev: meta.metaRev, subject: { type: 'link' } }),
    })
    return { status: res.status, url: ((await res.json()) as { url: string }).url }
  }, id)
  expect(link.status).toBe(201)
  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: WIDE })
  const pub = await visitor.newPage()
  const problems: string[] = []
  pub.on('pageerror', (e) => problems.push(String(e)))
  await pub.goto(link.url.replace(/^https?:\/\/[^/]+/, REAL))
  await expect(pub.getByRole('heading', { level: 1, name: '公開のページ' })).toBeVisible()
  await expect(pub.getByTestId('page-public-banner')).toContainText(
    'このページは、利用者が作ったものです。パスワードなどを入力しないでください。',
  )
  await expect(shown(pub).locator('#pub')).toHaveText('公開のページ', { timeout: 20_000 })
  // 枠の置き方（絵の箱いっぱい、地は白）は、公開の画面でも同じ（CSS を絵の部品が読む）。
  expect(
    await pub.locator('.page-stage iframe').evaluate((f) => {
      const cs = getComputedStyle(f)
      return [cs.position, cs.backgroundColor]
    }),
  ).toEqual(['absolute', 'rgb(255, 255, 255)'])
  await expect(pub.getByRole('textbox', { name: 'ページのソース' })).toHaveCount(0)
  mkdirSync(OUT, { recursive: true })
  await pub.screenshot({ path: `${OUT}/TP-4_公開リンク_${test.info().project.name}.png` })
  expect(problems).toEqual([])
  await visitor.close()
  await done(ume)
})

test('応答しない枠: 10 秒で捨てて「画面を読み込み直す」。自動の描き直しは止まる', async ({ browser, browserName }) => {
  // Firefox は、本体と中身が同じサイト（127.0.0.1 の別のポート）だと、終わらない処理で本体ごと固まる（v07 4.4 の 7）。
  // 守りは「中身を別の登録ドメインに置く」で、手元の2つのポートでは確かめられない。
  test.skip(
    browserName === 'firefox',
    'Firefox freezes the whole tab when the content origin is the same site (v07 4.4 #7)',
  )
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(p, '<p>重い</p><script>for(;;){}</script>')
  await openPage(ume, id)
  await expect(p.getByRole('alert')).toContainText('このページは応答していません', { timeout: 25_000 })
  await expect(p.locator('.page-stage iframe')).toHaveCount(0)
  await expect(toolbar(p).getByRole('button', { name: '自動で描き直す' })).toHaveAttribute('aria-pressed', 'false')
  // 本体の画面は動く（ソースに切り替えて直せる）。自動の描き直しは止まっているので、「見る」に戻っても枠は立たず、
  // 応答しない知らせが出たまま（終わらない処理を走らせ直さない）。
  await toSource(p)
  await source(p).fill('<p id="ok">直した</p>')
  await expect.poll(async () => (await readPage(p, id)).source).toBe('<p id="ok">直した</p>')
  await toView(p)
  await p.waitForTimeout(1500)
  await expect(p.locator('.page-stage iframe')).toHaveCount(0)
  await expect(p.getByRole('alert')).toContainText('このページは応答していません')
  // 読み直す。手元（本体と中身が同じサイト）の Chrome では、読み直した後も、終わらない処理の枠が残した重さで、次の枠が
  // すぐには描けないことがある（v07 4.4 の 7。中身を別の登録ドメインに置くのが守り）。ここでは、読み直しが起き、直した
  // ソースが残り、本体の画面が動くことまでを見る。
  const reloaded = p.waitForEvent('load')
  await p.getByRole('button', { name: '画面を読み込み直す' }).click()
  await reloaded
  await expect(toolbar(p)).toBeVisible({ timeout: 20_000 })
  await toSource(p)
  await expect(source(p)).toHaveValue('<p id="ok">直した</p>')
  await done(ume)
})

test('スマホ: 枠の高さを中身に合わせて、画面そのものを動かす。短く描き直せば縮む。100vh で伸びる中身は元の動き', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', '指で触る画面の見立て（isMobile）は Chromium だけ')
  test.setTimeout(150_000)
  const phone = { width: 390, height: 844 }
  const ume = await signIn(browser, UME, phone, { touch: true })
  const p = ume.page
  expect(await p.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
  const id = await createPage(p, '<div id="long" style="height:3000px">長い</div><p id="end">おわり</p>')
  await openPage(ume, id)
  await expect(shown(p).locator('#end')).toHaveText('おわり', { timeout: 20_000 })
  const stage = p.locator('.page-stage')
  await expect(stage).toHaveAttribute('data-fit', '')
  await expect.poll(async () => (await stage.boundingBox())?.height ?? 0, { timeout: 10_000 }).toBeGreaterThan(3000)
  // 外の文書が動き、最後まで届く（枠の中には動く所が無い）。
  await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  const end = await shown(p).locator('#end').boundingBox()
  expect(end).not.toBeNull()
  expect((end?.y ?? 0) + (end?.height ?? 0)).toBeLessThanOrEqual(phone.height + 1)
  expect(
    await shown(p)
      .locator('html')
      .evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBeLessThanOrEqual(1)
  await shot(p, 'TP-fit_スマホ_最後まで')

  // 短く描き直すと、枠も縮む。
  let res = await api(p, 'POST', `/api/pages/${id}/edit`, {
    base_version: 0,
    ops: [{ op: 'replace', find: 'height:3000px', replace: 'height:200px' }],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  // 描き直しが届いてから見る（届く前の枠で、高さを確かめない）。
  await expect
    .poll(
      () =>
        shown(p)
          .locator('#long')
          .evaluate((el) => el.getBoundingClientRect().height),
      { timeout: 20_000 },
    )
    .toBe(200)
  await expect(stage).toHaveAttribute('data-state', 'shown')
  await expect
    .poll(async () => (await stage.boundingBox())?.height ?? 0, { timeout: 20_000 })
    .toBeLessThan(phone.height)
  await expect(stage).toHaveAttribute('data-fit', '')

  // 100vh の見出し＋続き: 合わせるのをやめ、元の動き（決まった高さの枠の中で動かす）。膨らんだままにしない。
  res = await api(p, 'POST', `/api/pages/${id}/edit`, {
    base_version: 1,
    ops: [
      {
        op: 'replace',
        find: '<div id="long" style="height:200px">長い</div>',
        replace:
          '<style>body{margin:0}</style><div id="long" style="height:100vh">長い</div><div style="height:2000px"></div>',
      },
    ],
  })
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  await expect
    .poll(
      () =>
        shown(p)
          .locator('#long')
          .evaluate((el) => el.style.height),
      { timeout: 20_000 },
    )
    .toBe('100vh')
  await expect(stage).toHaveAttribute('data-state', 'shown')
  await expect(stage).not.toHaveAttribute('data-fit', /.*/, { timeout: 20_000 })
  await expect
    .poll(async () => (await stage.boundingBox())?.height ?? 0, { timeout: 10_000 })
    .toBeLessThan(phone.height)
  await done(ume)
})

test('パソコン: 枠の高さは今までどおり（中身に合わせない）', async ({ browser }) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(p, '<div style="height:3000px">長い</div><p id="end">おわり</p>')
  await openPage(ume, id)
  await expect(shown(p).locator('#end')).toHaveText('おわり', { timeout: 20_000 })
  const stage = p.locator('.page-stage')
  await expect(stage).not.toHaveAttribute('data-fit', /.*/)
  expect((await stage.boundingBox())?.height ?? 0).toBeLessThan(WIDE.height)
  await done(ume)
})
