// T2b-12: 文書の図（Mermaid）とグラフを、本物の Worker（2つ目のサーバー）と本物の中身の Worker（4つ目のサーバー）で通す。
// - 図は中身のオリジンの枠の中で描き、本体は絵（data: の画像）だけを受ける。本体のオリジンで Mermaid を動かさない。
// - 図の文が悪意でも、本体の画面に何も起きない。枠の中のコードが乗っ取られても（v07 4.4 の一覧を、図の枠で）、本体に
//   届かない。枠からの偽りの知らせは、画像としてだけ出る。
// - 描けないときは、理由と文を見せて直せる。グラフは数でないセルを飛ばす。公開リンクでも出る。Word の書き出しに絵が入る。
// 画面の絵は test-results/t2b12/（報告に使う）。
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { type BrowserContext, expect, type Frame, type Page, test } from '@playwright/test'
import { api, REAL, signIn, UME } from './fixtures/board'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
const OUT = 'test-results/t2b12'
const WIDE = { width: 1280, height: 900 }

const body = (page: Page) => page.getByRole('textbox', { name: /^本文/ })
const diagrams = (page: Page) => page.locator('.doc-editor .doc-diagram')

async function createDoc(page: Page, title: string, markdown: string): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/artifacts', { kind: 'doc', title })
  expect(res.status).toBe(201)
  const id = res.json.id
  const read = await api<{ version: number }>(page, 'GET', `/api/docs/${id}`)
  const edit = await api(page, 'POST', `/api/docs/${id}/edit`, {
    base_version: read.json.version,
    ops: [{ op: 'insert_after', after: null, markdown }],
  })
  expect(edit.status, JSON.stringify(edit.json)).toBe(200)
  return id
}

const FLOW =
  '```mermaid\nflowchart LR\n  accTitle: 申し込みの流れ\n  A[受付] --> B{確認}\n  B -->|OK| C[発送]\n  B -->|NG| D[連絡]\n```'
const TIMELINE = '```mermaid\ntimeline\n  title 製品の年表\n  2024 : 試作\n  2025 : 公開\n  2026 : 1.0\n```'
const BAR =
  '```chart\ntype: bar\ntitle: 月ごとの売上\n| 月 | 東京 | 大阪 |\n|---|---|---|\n| 1月 | 120 | 80 |\n| 2月 | 135 | なし |\n| 3月 | 160 | 110 |\n```'
const LINE =
  '```chart\ntype: line\ntitle: 会員数\n| 月 | 有料 | 無料 |\n|---|---|---|\n| 1月 | 10 | 40 |\n| 2月 | 14 | 52 |\n| 3月 | 21 | 60 |\n```'
const PIE =
  '```chart\ntype: pie\ntitle: 使い道\n| 項目 | 割合 |\n|---|---|\n| 開発 | 55 |\n| 営業 | 25 |\n| 運用 | 20 |\n```'
const BAD = '```mermaid\nflowchart LR\n  A --> --> B ((\n```'

/** 図の塊が全部、描けたか描けないかに落ち着くまで待つ。 */
async function settled(page: Page, n: number) {
  await expect(diagrams(page)).toHaveCount(n)
  await expect
    .poll(
      () =>
        page.$$eval('.doc-editor .doc-diagram', (els) =>
          els.every((e) => ['ready', 'error', 'empty'].includes((e as HTMLElement).dataset.state ?? '')),
        ),
      { timeout: 30_000 },
    )
    .toBe(true)
}

/** 本体のページに、乗っ取りの跡が無いか（alert、グローバルの印、本体の DOM に入った script・foreignObject）。 */
async function untouched(page: Page) {
  return page.evaluate(() => ({
    pwned: (window as unknown as { __pwned?: unknown }).__pwned ?? null,
    scripts: [...document.querySelectorAll('script')].filter((s) => !s.src).length,
    foreign: document.querySelectorAll('foreignObject, svg script').length,
    frames: document.querySelectorAll('iframe').length,
    title: document.title,
  }))
}

function watchDialogs(page: Page) {
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  return dialogs
}

async function shot(page: Page, name: string) {
  mkdirSync(OUT, { recursive: true })
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true })
}

test('図とグラフ: 枠で描いて絵だけを受ける。描けないときは理由と文。直すと描き直す。CSP は frame-src が中身の1つだけ', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const dialogs = watchDialogs(p)
  const id = await createDoc(p, '図とグラフの見本', ['# 図とグラフ', FLOW, TIMELINE, BAR, LINE, PIE, BAD].join('\n\n'))
  const frames: string[] = []
  p.on('request', (r) => {
    if (r.url().startsWith(CONTENT)) frames.push(new URL(r.url()).pathname)
  })
  const doc = await p.goto(`${REAL}/d/${id}`)
  expect(doc?.headers()['content-security-policy']).toContain(`frame-src ${CONTENT};`)
  // S13（TS-4）で殻に 'wasm-unsafe-eval'（wasm の組み立てだけ）が入った。JS の 'unsafe-eval' は無いまま。
  expect(doc?.headers()['content-security-policy']).not.toContain("'unsafe-eval'")
  await expect(body(p)).toBeEditable()
  await settled(p, 6)

  const states = await p.$$eval('.doc-editor .doc-diagram', (els) =>
    els.map((e) => [(e as HTMLElement).dataset.kind, (e as HTMLElement).dataset.state]),
  )
  expect(states).toEqual([
    ['mermaid', 'ready'],
    ['mermaid', 'ready'],
    ['chart', 'ready'],
    ['chart', 'ready'],
    ['chart', 'ready'],
    ['mermaid', 'error'],
  ])
  // 絵は data: の画像だけ。alt がある。
  const imgs = await p.$$eval('.doc-editor .doc-diagram img.doc-diagram-img:not([hidden])', (els) =>
    els.map((e) => ({
      src: (e as HTMLImageElement).src.slice(0, 30),
      alt: (e as HTMLImageElement).alt,
      w: (e as HTMLImageElement).naturalWidth,
    })),
  )
  expect(imgs).toHaveLength(5)
  for (const i of imgs) {
    expect(i.src.startsWith('data:image/svg+xml')).toBe(true)
    expect(i.alt).not.toBe('')
    expect(i.w).toBeGreaterThan(10)
  }
  expect(imgs[0]!.alt).toBe('図（flowchart）: 申し込みの流れ')
  expect(imgs[2]!.alt).toContain('棒グラフ: 月ごとの売上')
  // 数でないセルは飛ばして知らせる。グラフは本体の中で作るので、枠を立てない。
  await expect(diagrams(p).nth(2).locator('.doc-diagram-note')).toHaveText('数でないセルを 1 個、飛ばしました。')
  // 読み上げ用の隠した表。
  await expect(diagrams(p).nth(2).locator('table.sr-only th[scope="col"]')).toHaveText(['月', '東京', '大阪'])
  // 描けない図: 理由と文が見え、もう一度描くボタン。
  const bad = diagrams(p).nth(5)
  await expect(bad.getByRole('status')).toContainText('図を描けませんでした')
  await expect(bad.locator('pre.doc-diagram-source')).toBeVisible()
  await expect(bad.getByRole('button', { name: 'もう一度描く' })).toBeVisible()
  // 枠は、描き終えたら残らない。中身のオリジンへ行くのは、決まったファイルだけ。
  expect((await untouched(p)).frames).toBe(0)
  expect(new Set(frames.map((f) => f.replace(/\.[0-9a-f]{16}\.js$/, '.js')))).toEqual(
    new Set(['/runner.html', '/lib/runner.js', '/lib/mermaid.js']),
  )
  expect(ume.external.filter((u) => !u.startsWith(CONTENT))).toEqual([])
  // 本体のオリジンで Mermaid を動かしていない（本体の束に Mermaid が無い）。
  expect(await p.evaluate(() => 'mermaid' in window || '__bp_mermaid' in window)).toBe(false)

  // 直して描き直す: 文の欄で、壊れた所を直す。
  const code = bad.locator('pre.doc-diagram-source code')
  await code.click()
  // 文の欄の中だけを選ぶ（Ctrl+A は文書の全部を選ぶ）。
  await code.evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    const sel = getSelection() as Selection
    sel.removeAllRanges()
    sel.addRange(r)
  })
  await p.keyboard.type('flowchart LR\n  A --> B')
  await expect(bad).toHaveAttribute('data-state', 'ready', { timeout: 20_000 })
  await expect(bad.locator('img.doc-diagram-img')).toBeVisible()

  if (browserName === 'chromium') {
    await shot(p, 'wide-light')
    await p.setViewportSize({ width: 390, height: 844 })
    await shot(p, 'narrow-light')
    await p.setViewportSize(WIDE)
  }
  expect(dialogs).toEqual([])
  expect(ume.problems).toEqual([])
  await ume.context.close()
})

test('悪意の図の文: 本体の画面に何も起きない（スクリプト、イベントの属性、クリックの関数、緩める設定、リンク）', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const dialogs = watchDialogs(p)
  const evil = [
    '```mermaid\n%%{init: {"securityLevel": "loose", "startOnLoad": true}}%%\nflowchart LR\n  A["<img src=x onerror=\'parent.__pwned=1;alert(1)\'>"] --> B["<script>parent.__pwned=2</script>"]\n  click A call alert("x")\n  click B href "javascript:parent.__pwned=3"\n```',
    '```mermaid\nsequenceDiagram\n  participant A as <iframe src=javascript:alert(1)>\n  A->>A: <svg onload=alert(1)>\n```',
    '```mermaid\nflowchart LR\n  A --> B\n  style A fill:url(https://example.com/x.png)\n  click A "https://example.com" _blank\n```',
    '```chart\ntype: bar\ntitle: <script>alert(1)</script><foreignObject>\n| <img src=x onerror=alert(1)> | "><svg onload=alert(1)> |\n|---|---|\n| <iframe> | 3 |\n```',
  ].join('\n\n')
  const id = await createDoc(p, '悪意の図', evil)
  await p.goto(`${REAL}/d/${id}`)
  await settled(p, 4)
  // 本体の DOM に、文の中の要素が入っていない（文字としてだけある）。
  const check = await untouched(p)
  expect(check.pwned).toBeNull()
  expect(check.foreign).toBe(0)
  expect(check.frames).toBe(0)
  expect(await p.locator('.doc-editor img[src="x"], .doc-editor iframe, .doc-editor svg[onload]').count()).toBe(0)
  for (const src of await p.$$eval('.doc-editor img.doc-diagram-img:not([hidden])', (els) =>
    els.map((e) => (e as HTMLImageElement).src),
  ))
    expect(src.startsWith('data:image/svg+xml')).toBe(true)
  // 絵の上をクリックしても、どこへも移らない（絵は画像）。
  const pages = ume.context.pages().length
  await diagrams(p)
    .first()
    .locator('img')
    .click({ force: true })
    .catch(() => {})
  await p.waitForTimeout(300)
  expect(ume.context.pages().length).toBe(pages)
  expect(p.url()).toBe(`${REAL}/d/${id}`)
  expect(dialogs).toEqual([])
  expect(await p.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned ?? null)).toBeNull()
  await ume.context.close()
})

/** 中身のオリジンの Mermaid の束を止めて、枠を生かしたままにする（枠の中のコードが乗っ取られた形を試すため）。 */
async function holdMermaid(context: BrowserContext) {
  let release = () => {}
  const gate = new Promise<void>((r) => {
    release = r
  })
  await context.route(`${CONTENT}/lib/mermaid.*`, async (route) => {
    await gate
    await route.continue().catch(() => {})
  })
  return () => release()
}

async function diagramFrame(page: Page): Promise<Frame> {
  await expect
    .poll(() => page.frames().find((f) => f.url().startsWith(`${CONTENT}/runner.html#`)) ?? null)
    .not.toBeNull()
  return page.frames().find((f) => f.url().startsWith(`${CONTENT}/runner.html#`)) as Frame
}

test('乗っ取られた図の枠（v07 4.4）: 本体の保存場所・DOM・API・上の窓に届かない。偽りの絵は画像としてだけ出る', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const dialogs = watchDialogs(p)
  const id = await createDoc(p, '乗っ取りの試し', '```mermaid\nflowchart LR\n  A --> B\n```')
  const release = await holdMermaid(ume.context)
  // 枠から本体への依頼で、答えが返ったもの（＝本体に届いたもの）。止められたもの（CSP）は、理由つきで別に控える。
  const apiHits: string[] = []
  const blocked: string[] = []
  p.on('response', (r) => {
    if (r.url().startsWith(REAL) && r.frame() !== p.mainFrame()) apiHits.push(r.url())
  })
  p.on('requestfailed', (r) => {
    if (r.url().startsWith(REAL) && r.frame() !== p.mainFrame()) blocked.push(`${r.url()} ${r.failure()?.errorText}`)
  })
  await p.goto(`${REAL}/d/${id}`)
  const frame = await diagramFrame(p)
  // 枠の属性（v07 4.2）。
  const attrs = await p.$eval('iframe.doc-diagram-frame', (f) => ({
    sandbox: f.getAttribute('sandbox'),
    allow: f.getAttribute('allow'),
    referrer: f.getAttribute('referrerpolicy'),
    hidden: f.getAttribute('aria-hidden'),
  }))
  expect(attrs).toEqual({ sandbox: 'allow-scripts', allow: '', referrer: 'no-referrer', hidden: 'true' })

  // 1・2・3・5: 枠の中のコードが試す。
  const tried = await frame.evaluate(async (real) => {
    const out: Record<string, string> = {}
    const attempt = async (name: string, fn: () => unknown) => {
      try {
        const v = await fn()
        out[name] = `ok:${String(v).slice(0, 40)}`
      } catch (e) {
        out[name] = `blocked:${(e as Error).name}`
      }
    }
    await attempt('origin', () => self.origin)
    await attempt('cookie', () => document.cookie)
    await attempt('localStorage', () => {
      localStorage.setItem('pwned', '1')
      return localStorage.length
    })
    await attempt('parentDocument', () => parent.document.title)
    await attempt('parentLocation', () => parent.location.href)
    await attempt('fetchApi', () => fetch(`${real}/api/me`, { credentials: 'include' }).then((r) => r.status))
    await attempt('fetchExternal', () => fetch('https://example.com/').then((r) => r.status))
    await attempt('xhr', () => {
      const x = new XMLHttpRequest()
      x.open('GET', `${real}/api/me`, false)
      x.send()
      return x.status
    })
    await attempt('beacon', () => navigator.sendBeacon(`${real}/api/me`, 'x'))
    await attempt('open', () => window.open('https://example.com/'))
    await attempt('topNavigate', () => {
      top!.location.href = 'https://example.com/'
      return 'sent'
    })
    await attempt('alert', () => alert('x'))
    return out
  }, REAL)
  expect(tried.origin).toBe('ok:null')
  expect(tried.cookie).toMatch(/^blocked:/)
  expect(tried.localStorage).toMatch(/^blocked:/)
  // 本体の保存場所は、変わっていない。
  expect(await p.evaluate(() => Object.keys(localStorage).some((k) => k.includes('pwned')))).toBe(false)
  expect(tried.parentDocument).toMatch(/^blocked:/)
  expect(tried.parentLocation).toMatch(/^blocked:/)
  expect(tried.fetchApi).toMatch(/^blocked:/)
  expect(tried.fetchExternal).toMatch(/^blocked:/)
  expect(tried.xhr).toMatch(/^blocked:/)
  expect(tried.open).toMatch(/^(ok:null|blocked:)/)
  // sendBeacon は、送れなくても true を返しうる（CSP の connect-src で止まる）。届いていないことは apiHits で見る。
  expect(tried.beacon).toMatch(/^(ok:(true|false)|blocked:)/)
  expect(p.url()).toBe(`${REAL}/d/${id}`)
  expect(ume.context.pages()).toHaveLength(1)

  // 6: 偽りの知らせ。印の違う・形の違う・大きすぎるものは捨て、印の合う `image` は、画像としてだけ出る（中の script は動かない）。
  await frame.evaluate(() => {
    const nonce = location.hash.slice(1)
    parent.postMessage({ type: 'image', nonce: 'f'.repeat(32), svg: '<svg/>', width: 5, height: 5 }, '*')
    parent.postMessage({ type: 'html', nonce, html: '<img src=x onerror="parent.__pwned=1">' }, '*')
    parent.postMessage({ type: 'image', nonce, svg: '<div>not svg</div>', width: 5, height: 5 }, '*')
    parent.postMessage({ type: 'image', nonce, svg: '<svg/>', width: 1e9, height: 5 }, '*')
    parent.postMessage({ type: 'open_link', nonce, url: 'javascript:parent.__pwned=1' }, '*')
    parent.postMessage(
      {
        type: 'image',
        nonce,
        svg: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><script>parent.__pwned=1;top.__pwned=1</script><foreignObject width="200" height="60"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="top.__pwned=2"/>偽</div></foreignObject><image href="https://example.com/x.png"/><text y="40">偽りの絵</text></svg>',
        width: 200,
        height: 60,
      },
      '*',
    )
  })
  const block = diagrams(p).first()
  await expect(block).toHaveAttribute('data-state', 'ready')
  const shown = await block.locator('img.doc-diagram-img').getAttribute('src')
  expect(shown?.startsWith('data:image/svg+xml')).toBe(true)
  await p.waitForTimeout(500)
  const after = await untouched(p)
  expect(after.pwned).toBeNull()
  expect(after.foreign).toBe(0)
  expect(after.frames).toBe(0)
  expect(dialogs).toEqual([])
  // 枠から本体へ、ログインつきの依頼は届いていない（出かけたものは、CSP で止まっている）。
  expect(apiHits).toEqual([])
  for (const b of blocked) expect(b).toMatch(/BLOCKED|CSP|blocked|NS_ERROR/i)
  console.log(`止められた依頼: ${JSON.stringify(blocked)}`)
  release()
  await ume.context.close()
})

test('乗っ取られた図の枠: 枠ごとの移動（本体の URL へ、外へ、中身の中で）と、2回目の ready は、枠を捨てて知らせる', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createDoc(p, '移動の試し', '```mermaid\nflowchart LR\n  A --> B\n```')
  const release = await holdMermaid(ume.context)
  const hits: string[] = []
  p.on('request', (r) => {
    if (r.frame() !== p.mainFrame()) hits.push(r.url().split('#')[0] as string)
  })
  await p.goto(`${REAL}/d/${id}`)
  const block = diagrams(p).first()

  // 9: 本体の URL へ移る → 本体の frame-src に 'self' が無いので、依頼が出ない。枠は応答しなくなり、時間切れで捨てる。
  let frame = await diagramFrame(p)
  await frame.evaluate((real) => {
    location.href = `${real}/api/me`
  }, REAL)
  await expect(block).toHaveAttribute('data-state', 'error', { timeout: 20_000 })
  expect(hits.filter((u) => u.startsWith(REAL))).toEqual([])
  await expect(block.getByRole('status')).not.toBeEmpty()

  // 4: 中身のオリジンの中で、別の印の runner へ移る → 印の違う ready が来るので、移動として捨てる。
  await block.getByRole('button', { name: 'もう一度描く' }).click()
  frame = await diagramFrame(p)
  await frame.evaluate(() => {
    // `#` だけを変えても同じ文書のまま（移動ではない）。読み込み直して、別の印の runner にする。
    location.hash = 'a'.repeat(32)
    location.reload()
  })
  await expect(block.getByRole('status')).toHaveText('図の枠が別の場所へ移動しようとしたので、止めました。', {
    timeout: 20_000,
  })

  // 2回目の ready → 移動として捨てる。
  await block.getByRole('button', { name: 'もう一度描く' }).click()
  frame = await diagramFrame(p)
  await frame.evaluate(() => parent.postMessage({ type: 'ready', nonce: location.hash.slice(1) }, '*'))
  await expect(block.getByRole('status')).toHaveText('図の枠が別の場所へ移動しようとしたので、止めました。')

  // 外へ移る → 本体の frame-src で止まる。
  await block.getByRole('button', { name: 'もう一度描く' }).click()
  frame = await diagramFrame(p)
  await frame.evaluate(() => {
    location.href = 'https://example.com/'
  })
  await expect(block).toHaveAttribute('data-state', 'error', { timeout: 20_000 })
  expect(hits.filter((u) => u.startsWith('https://example.com'))).toEqual([])
  expect(p.url()).toBe(`${REAL}/d/${id}`)
  expect((await untouched(p)).frames).toBe(0)
  release()
  await ume.context.close()
})

test('公開リンクでも出る（暗い画面も）。Word の書き出しに、図とグラフが絵（PNG）で入る', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createDoc(p, '公開の図', ['# 公開の図', FLOW, BAR, PIE].join('\n\n'))
  await p.goto(`${REAL}/d/${id}`)
  await settled(p, 3)

  // Word の書き出し: 絵が3枚（word/media）。
  const download = p.waitForEvent('download')
  await p.getByRole('button', { name: 'そのほかの操作' }).click()
  await p.getByRole('menuitem', { name: 'Word で書き出す' }).click()
  const file = `${OUT}/diagrams-${browserName}.docx`
  mkdirSync(OUT, { recursive: true })
  await (await download).saveAs(file)
  const list = execFileSync('unzip', ['-l', file], { encoding: 'utf8' })
  expect((list.match(/word\/media\/[^\s]+\.png/g) ?? []).length).toBe(3)

  const link = await p.evaluate(async (docId) => {
    const meta = (await (await fetch(`/api/artifacts/${docId}`)).json()) as { metaRev: number }
    const res = await fetch(`/api/artifacts/${docId}/shares`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metaRev: meta.metaRev, subject: { type: 'link' } }),
    })
    return { status: res.status, url: ((await res.json()) as { url: string }).url }
  }, id)
  expect(link.status).toBe(201)
  const visitor = await browser.newContext({ locale: 'ja-JP', viewport: WIDE, colorScheme: 'dark' })
  // 初めの台本は枠の中でも動くので、上の窓だけで書く（sandbox の枠では localStorage が例外になる）。
  await visitor.addInitScript(() => {
    if (window === window.top) localStorage.setItem('app:color-scheme', 'dark')
  })
  const pub = await visitor.newPage()
  const problems: string[] = []
  pub.on('pageerror', (e) => problems.push(String(e)))
  await pub.goto(link.url.replace(/^https?:\/\/[^/]+/, REAL))
  await expect(pub.getByRole('heading', { level: 1, name: '公開の図' })).toBeVisible()
  const blocks = pub.locator('[data-slot="public-body"] .doc-diagram')
  await expect(blocks).toHaveCount(3)
  await expect(blocks.nth(0)).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
  await expect(blocks.nth(1)).toHaveAttribute('data-state', 'ready')
  await expect(blocks.nth(2)).toHaveAttribute('data-state', 'ready')
  // 文は閉じていて、「文を見る」で開く。
  await expect(blocks.nth(0).locator('pre')).toBeHidden()
  await blocks.nth(0).getByRole('button', { name: '文を見る' }).click()
  await expect(blocks.nth(0).locator('pre')).toBeVisible()
  if (browserName === 'chromium') {
    await shot(pub, 'public-dark-wide')
    await pub.setViewportSize({ width: 390, height: 844 })
    await shot(pub, 'public-dark-narrow')
  }
  expect(problems).toEqual([])
  await visitor.close()
  await ume.context.close()
})
