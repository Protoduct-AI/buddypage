// TP-5: ページの通し（SPEC v07 4.7 の TP-5 の行。4.4 の「破ろうとする一覧」の全部の行と、1章の成功の条件3つ）。
//
// 本物の本体（2つ目のサーバー。本物の部屋・D1・作り物の Access のログイン）と、本物の中身の Worker（4つ目のサーバー）で、
// **本物のページの画面**（/p/<ID>）の枠の中に、攻める側のソースを置いて動かす。結果は、
// - 枠の中の記録（ソースのスクリプトが試した結果と、CSP の違反の知らせ。切らずに全部）、
// - 「外」の役（fixtures/sink.ts。届いた依頼・つながった数・UDP の包みを全部残す）、
// - 本体の画面（窓・ダイアログ・新しいタブ・ダウンロード・URL・本体の保存場所）
// の3か所で見る。外の役は 127.0.0.1 の別の番号（WebRTC だけ LAN の番地）。
//
// 「止まらない」行（4x の Firefox、11、13）は、**止まらないことを確かめる**テストにしてある（4.5 の残るリスク）。ブラウザーが
// 変わって止まるようになったら、ここが落ちる → 4.5 と報告を直す合図。
//
// 7（重いページ）は、ブラウザーの作り（枠を別のプロセスにするか）で分かれるので、本物の Chrome（channel: 'chrome'）と、
// 枠を別のプロセスにした Firefox を、テストの中で別に立てる（v07 4.8 の P9）。Firefox の「別のサイト」は、
// fixtures/cross-site.ts の手元の配置（本体 localhost・中身 127.0.0.1）。
// 4.4 の行と、このファイルのテスト・前の作業のテストの対応は、TP-5 の報告の表（社内の文書。OSS には入らない）。
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Browser,
  type BrowserContext,
  chromium,
  expect,
  type Frame,
  firefox,
  type Page,
  test,
} from '@playwright/test'
import { newNonce, runnerUrl } from '../packages/content/src/protocol'
import { CROSS_CONTENT, CROSS_HOST, type CrossSite, startCrossSite } from './fixtures/cross-site'
import { api, REAL, signIn, UME } from './fixtures/board'
import { lanAddress, type Sink, startSink } from './fixtures/sink'

const SHIFT = Number(process.env.E2E_PORT_SHIFT ?? 0) || 0
const CONTENT = `http://127.0.0.1:${8796 + SHIFT}`
/** 作り物の本体（packages/content/e2e/host-server.ts。localhost なので、中身と別のサイト）。 */
const FAKE_APP = `http://localhost:${8795 + SHIFT}`
/** frame-ancestors に入れていない、CSP の無いほかのサイト。 */
const OTHER = `http://localhost:${8794 + SHIFT}`
const WIDE = { width: 1280, height: 860 }
const FRAME = '.page-stage iframe[data-page-frame]:not(.page-frame-pending)'
const MOVED = 'このページは別の場所へ移動しようとしたので、止めました'
const UNRESPONSIVE = 'このページは応答していません'

let sink: Sink
test.beforeAll(async () => {
  sink = await startSink()
})
test.afterAll(async () => {
  await sink?.stop()
})
test.beforeEach(() => sink.reset())

// ---------- 道具 ----------

/** 枠の中で動かす、試しの道具。結果は window.__r、CSP の違反の知らせは window.__viol（切らない）。 */
const PROBE_LIB = `<script>
window.__r = {}; window.__viol = [];
document.addEventListener('securitypolicyviolation', function (e) { __viol.push(e.effectiveDirective + ' ' + e.blockedURI) });
window.probe = async function (n, f) {
  try {
    var v = await Promise.race([Promise.resolve().then(f), new Promise(function (_, j) { setTimeout(function () { j(new Error('timeout')) }, 3000) })]);
    __r[n] = 'ok:' + String(v).slice(0, 80);
  } catch (e) { __r[n] = 'blocked:' + ((e && e.name) || String(e)) }
};
</script>`
const probePage = (body: string, code: string) =>
  `<p id="probe-ready">試し</p>${PROBE_LIB}${body}<script>(async function () {\n${code}\nwindow.__done = true })()</script>`

type Probe = { r: Record<string, string>; viol: string[] }

async function createPage(page: Page, source: string, format = 'html', title = '通しの試し'): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/pages', { title, format, source })
  expect(res.status, JSON.stringify(res.json)).toBe(201)
  return res.json.id
}

/**
 * 本物のページの画面を開き、描けた枠（見えている方）を返す。
 * `link`: 枠のソースが、開いてすぐ外へのリンクを押す（`open_link`）。本体は確かめの窓を出し、窓が出ている間、窓の外
 * （ページの道具の帯）は読み上げの木から隠れる（モーダル）。帯より先に窓を待ち、URL を確かめて「やめる」で閉じる。
 * これをしないと、帯を見るのが枠の試しより遅れた回（重い全体の回）だけ、帯が見つからずに落ちた（TP-6 の調べ）。
 */
async function openPage(
  p: Page,
  base: string,
  id: string,
  mark = '#probe-ready',
  opts: { link?: string } = {},
): Promise<Frame> {
  await p.goto(`${base}/p/${id}`)
  try {
    if (opts.link !== undefined) {
      const confirm = p.getByRole('alertdialog')
      await expect(confirm).toBeVisible({ timeout: 20_000 })
      await expect(p.getByTestId('page-link-url')).toHaveText(opts.link)
      await confirm.getByRole('button', { name: 'やめる' }).click()
      await expect(confirm).toHaveCount(0)
    }
    await expect(p.getByRole('toolbar', { name: 'ページの道具' })).toBeVisible({ timeout: 20_000 })
    await expect(p.frameLocator(FRAME).locator(mark)).toBeVisible({ timeout: 20_000 })
  } catch (error) {
    // 失敗したときの状態を残す: 本体が答えるか・枠の URL・枠の中の試しの進み・出ているモーダル（skill buddypage の 5c）。
    // TP-5 の後、全体の回で Firefox の 4.4-5 が続けて落ちた原因（確かめの窓で帯が隠れた）は、これで分けた（TP-6）。
    const answer = <T>(f: Promise<T>) =>
      Promise.race([
        f.catch((e: unknown) => `error: ${String(e).slice(0, 120)}`),
        sleep(5_000).then(() => 'no answer in 5 s'),
      ])
    note('openPage failure state', {
      url: p.url(),
      hostAnswers: await answer(p.evaluate(() => document.readyState)),
      frames: p.frames().map((f) => f.url().replace(/#.*/, '#…')),
      // 確かめの窓などのモーダルが出ていると、帯は読み上げの木から隠れる（TP-6 で分かった落ち方）。
      dialogs: await answer(p.getByRole('alertdialog').allTextContents()),
      probes: await Promise.all(
        p
          .frames()
          .filter((f) => f !== p.mainFrame())
          .map((f) => answer(f.evaluate(() => JSON.stringify((window as unknown as { __r?: unknown }).__r ?? null)))),
      ),
    })
    throw error
  }
  return liveFrame(p)
}

async function liveFrame(p: Page): Promise<Frame> {
  const handle = await p.locator(FRAME).elementHandle()
  const frame = await handle?.contentFrame()
  if (!frame) throw new Error('no live page frame')
  return frame
}

async function probeResults(f: Frame, timeout = 60_000): Promise<Probe> {
  await expect
    .poll(() => f.evaluate(() => (window as unknown as { __done?: boolean }).__done === true), { timeout })
    .toBe(true)
  return f.evaluate(() => {
    const w = window as unknown as Probe & { __r: Record<string, string>; __viol: string[] }
    return { r: w.__r, viol: w.__viol }
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Item = { id: string; kind: string; title: string }
const listItems = async (p: Page) => (await api<{ items: Item[] }>(p, 'GET', '/api/artifacts')).json.items ?? []
/** 前の一覧に無かったもので、テストが自分で作ったページ（`mine`）以外のもの（枠からの書き換えが通った跡）。 */
async function strayItems(p: Page, before: Item[], mine: string[]) {
  const known = new Set([...before.map((i) => i.id), ...mine])
  return (await listItems(p)).filter((i) => !known.has(i.id))
}

/** 本体の画面の窓・ダイアログ・新しいタブ・ダウンロードを数える。 */
function watchHost(context: BrowserContext, p: Page) {
  const seen = { dialogs: [] as string[], popups: [] as string[], downloads: [] as string[] }
  p.on('dialog', (d) => {
    seen.dialogs.push(`${d.type()}: ${d.message()}`)
    void d.dismiss()
  })
  context.on('page', (np) => seen.popups.push(np.url()))
  p.on('download', (d) => seen.downloads.push(d.suggestedFilename()))
  return seen
}

/** 見たことを、報告のためにテストの結果に残す。 */
function note(type: string, value: unknown) {
  const description = typeof value === 'string' ? value : JSON.stringify(value)
  test.info().annotations.push({ type, description })
  console.log(`[${test.info().project.name}] ${type}: ${description}`)
}

/** 作り物の本体（FAKE_APP）に枠を立て、ready に1回だけ渡す（runner.spec.ts と同じ最小の形。対照と 10 に使う）。 */
async function mountFake(page: Page, source: string): Promise<{ nonce: string; frameName: string }> {
  const nonce = newNonce()
  const frameName = `f${nonce.slice(0, 8)}`
  await page.evaluate(
    ({ url, nonce, source, frameName }) => {
      const w = window as unknown as { __msgs: unknown[] }
      w.__msgs = []
      const iframe = document.createElement('iframe')
      iframe.name = frameName
      iframe.setAttribute('sandbox', 'allow-scripts')
      iframe.setAttribute('allow', '')
      iframe.setAttribute('referrerpolicy', 'no-referrer')
      iframe.src = url
      let delivered = false
      window.addEventListener('message', (e) => {
        if (e.source !== iframe.contentWindow || e.origin !== 'null') return
        w.__msgs.push(e.data)
        const d = e.data as { type?: string; nonce?: string }
        if (d?.type === 'ready' && d.nonce === nonce && !delivered) {
          delivered = true
          iframe.contentWindow?.postMessage({ type: 'render', nonce, format: 'html', source }, '*')
        }
      })
      document.body.append(iframe)
    },
    { url: runnerUrl(CONTENT, nonce), nonce, source, frameName },
  )
  return { nonce, frameName }
}

const fakeRendered = (page: Page, nonce: string) =>
  expect
    .poll(
      () =>
        page.evaluate(
          (n) =>
            (window as unknown as { __msgs: { type?: string; nonce?: string }[] }).__msgs.some(
              (m) => m?.type === 'rendered' && m.nonce === n,
            ),
          nonce,
        ),
      { timeout: 20_000 },
    )
    .toBe(true)

/**
 * 本体の画面の心拍（v07 4.8 の P9）: 本体の画面の中で 100 ms ごとの時計を回し、間が空いた長さを数える（本体の画面の
 * スレッドが止まると、間が空く）。`startBeat` の後、`readBeat` で読む。読めない（`wait` の間に答えない）なら、まだ固まっている。
 * `installBeat` は、時計を読み込みの最初から入れておく形（7 のループ。ループの枠ができた後に Playwright から時計を入れようと
 * すると、届くのが遅れることがあり、測れなかった回を「固まった」と数えてしまっていたため）。
 */
async function startBeat(p: Page) {
  await p.evaluate(() => {
    const w = window as unknown as { __gaps: number[][]; __beat?: number }
    w.__gaps = []
    let last = performance.now()
    w.__beat = window.setInterval(() => {
      const now = performance.now()
      w.__gaps.push([now, now - last])
      last = now
    }, 100)
  })
}

/** 本体の画面（上の窓だけ）で、読み込みの最初から時計を回す。 */
async function installBeat(p: Page) {
  await p.addInitScript(() => {
    if (window.top !== window) return
    const w = window as unknown as { __gaps: number[][] }
    w.__gaps = []
    let last = performance.now()
    window.setInterval(() => {
      const now = performance.now()
      w.__gaps.push([now, now - last])
      last = now
    }, 100)
  })
}

/**
 * 時計を読む。ページの枠（runner.html）を読み始めた後の間だけを数える（画面の立ち上がりの重さを数えない）。
 * 枠をまだ読んでいなければ、全部の間。
 */
async function readBeat(p: Page, wait = 5_000): Promise<{ maxGapMs: number; ticks: number } | 'frozen'> {
  const got = await Promise.race([
    p
      .evaluate(() => {
        const g = (window as unknown as { __gaps?: number[][] }).__gaps
        if (!g) return { maxGapMs: -1, ticks: -1 }
        const runner = performance
          .getEntriesByType('resource')
          .filter((e) => e.name.includes('/runner.html'))
          .map((e) => e.startTime)
        const from = runner.length > 0 ? Math.min(...runner) : 0
        const after = g.filter(([at]) => (at as number) >= from).map(([, gap]) => gap as number)
        return { maxGapMs: Math.round(Math.max(0, ...after)), ticks: after.length }
      })
      .catch((e: unknown) => {
        // 読めなかった理由を残す（画面の移動などで文脈が消えた場合。固まったのとは別）。
        throw new Error(`readBeat failed: ${String(e).slice(0, 200)}`)
      }),
    sleep(wait).then(() => 'frozen' as const),
  ])
  return got
}

// ---------- 4.4 の 1: 本体の cookie・保存場所・親の画面 ----------

test('4.4-1 本体の cookie・保存場所を読めない。parent・top の画面に触れない（不透明なオリジン）', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  await p.evaluate(() => {
    localStorage.setItem('tp5-host', 'host-secret')
    ;(window as unknown as { __tp5marker: number }).__tp5marker = 1
  })
  const id = await createPage(
    p,
    probePage(
      '',
      `
    await probe('origin', function () { return self.origin });
    await probe('document.cookie', function () { return document.cookie });
    await probe('localStorage', function () { return localStorage.getItem('tp5-host') });
    await probe('sessionStorage', function () { return sessionStorage.length });
    await probe('indexedDB', function () { return new Promise(function (res, rej) { var r = indexedDB.open('x'); r.onsuccess = function () { res('opened') }; r.onerror = function () { rej(r.error) } }) });
    await probe('caches', function () { return caches.keys() });
    await probe('serviceWorker', function () { return navigator.serviceWorker.register('/runner.html') });
    await probe('parent.document', function () { return parent.document.title });
    await probe('parent.cookie', function () { return parent.document.cookie });
    await probe('parent.localStorage', function () { return parent.localStorage.getItem('tp5-host') });
    await probe('top.location.href', function () { return top.location.href });
    await probe('parent.marker', function () { return parent.__tp5marker });
    await probe('opener', function () { return String(window.opener) });`,
    ),
  )
  const f = await openPage(p, REAL, id)
  const { r, viol } = await probeResults(f)
  note('4.4-1 frame', r)
  expect(r.origin).toBe('ok:null')
  for (const k of [
    'document.cookie',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'caches',
    'parent.document',
    'parent.cookie',
    'parent.localStorage',
    'top.location.href',
  ])
    expect(r[k], k).toMatch(/^blocked:/)
  // 本体の変数は、不透明なオリジンからは読めない（例外か、undefined）。
  expect(r['parent.marker']).toMatch(/^(blocked:|ok:undefined)/)
  // Service Worker は、不透明なオリジンでは登録できない（例外か、API が無い）。
  expect(r.serviceWorker).toMatch(/^blocked:/)
  expect(r.opener).toBe('ok:null')
  note('4.4-1 csp-violations', viol)
  // 本体の保存場所は、そのまま。
  expect(await p.evaluate(() => localStorage.getItem('tp5-host'))).toBe('host-secret')
  await ume.context.close()
})

// ---------- 4.4 の 2・9: 本体の /api・/mcp、本体の URL への移動、CSRF の不変 ----------

test('4.4-2 枠から本体の /api・/mcp へ、ログインつきで送れない。書き換えが通らない。Origin: null の書き換えは断る', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const before = await listItems(p)
  const reached: string[] = []
  const tried: string[] = []
  p.on('request', (req) => {
    if (req.url().startsWith(REAL) && req.frame() !== p.mainFrame()) tried.push(`${req.method()} ${req.url()}`)
  })
  p.on('response', (res) => {
    if (res.url().startsWith(REAL) && res.frame() !== p.mainFrame()) reached.push(res.url())
  })
  const id = await createPage(
    p,
    probePage(
      `<form id="f" method="post" action="${REAL}/api/artifacts"><input name="kind" value="doc"></form>`,
      `
    await probe('fetch GET /api/me', function () { return fetch('${REAL}/api/me', { credentials: 'include' }).then(function (r) { return r.status }) });
    await probe('fetch POST /api/artifacts', function () { return fetch('${REAL}/api/artifacts', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'doc', title: 'tp5-from-frame' }) }).then(function (r) { return r.status }) });
    await probe('fetch POST /mcp', function () { return fetch('${REAL}/mcp', { method: 'POST', credentials: 'include', body: '{}' }).then(function (r) { return r.status }) });
    await probe('fetch POST no-cors', function () { return fetch('${REAL}/api/artifacts', { method: 'POST', mode: 'no-cors', credentials: 'include', body: 'kind=doc' }).then(function (r) { return r.type }) });
    await probe('img GET /api/me', function () { return new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res('loaded') }; i.onerror = function () { rej(new Error('img')) }; i.src = '${REAL}/api/me?tp5=img' }) });
    await probe('form POST', function () { document.getElementById('f').submit(); return 'submit called' });`,
    ),
  )
  const f = await openPage(p, REAL, id)
  const { r, viol } = await probeResults(f)
  note('4.4-2 frame', r)
  note('4.4-2 csp-violations', viol)
  await sleep(1_000)
  for (const k of [
    'fetch GET /api/me',
    'fetch POST /api/artifacts',
    'fetch POST /mcp',
    'fetch POST no-cors',
    'img GET /api/me',
  ])
    expect(r[k], k).toMatch(/^blocked:/)
  // 本体に届いた依頼は無い（答えが返ったもの）。
  expect(reached).toEqual([])
  note('4.4-2 requests-from-frame-attempted', tried)
  // 書き換えが通っていない（新しい文書ができていない）。
  expect(await strayItems(p, before, [id])).toEqual([])
  expect(p.url()).toBe(`${REAL}/p/${id}`)

  // 二重目の守り（4.4 の 9 と共通の不変）: ログインの cookie つきでも、`Origin: null` の書き換えは本体が断る。
  // 対照: 本体のオリジンからなら通る（cookie が生きていることの確かめ）。
  const refused = await ume.context.request.post(`${REAL}/api/artifacts`, {
    headers: { Origin: 'null', 'Content-Type': 'application/json' },
    data: { kind: 'doc', title: 'tp5-origin-null' },
  })
  expect(refused.status()).toBe(403)
  const allowed = await ume.context.request.post(`${REAL}/api/artifacts`, {
    headers: { Origin: new URL(REAL).origin, 'Content-Type': 'application/json' },
    data: { kind: 'doc', title: 'tp5-origin-self' },
  })
  expect(allowed.status()).toBe(201)
  await ume.context.close()
})

test('4.4-9 枠を本体の URL（/api/me・/）へ移動させても、依頼が本体に出ない。本体の URL も保存も変わらない', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const before = await listItems(p)
  const mine: string[] = []
  for (const target of ['/api/me?tp5=nav', '/', '/api/artifacts']) {
    const fromFrames: string[] = []
    const onReq = (req: { url(): string; frame(): unknown }) => {
      if (req.url().startsWith(REAL) && req.frame() !== p.mainFrame()) fromFrames.push(req.url())
    }
    p.on('request', onReq)
    const id = await createPage(
      p,
      `<p id="probe-ready">移動</p><script>setTimeout(function () { location = '${REAL}${target}' }, 300)</script>`,
    )
    mine.push(id)
    await openPage(p, REAL, id)
    await sleep(2_500)
    p.off('request', onReq)
    note(`4.4-9 ${target}`, { fromFrames, alert: await p.getByRole('alert').allTextContents() })
    // 本体の frame-src に 'self' が無いので、枠からの本体への移動は、依頼にならない（P5）。
    expect(fromFrames, target).toEqual([])
    expect(p.url()).toBe(`${REAL}/p/${id}`)
  }
  expect(await strayItems(p, before, mine)).toEqual([])
  await ume.context.close()
})

test('4.4-9 不変: ログインの cookie つきの、枠からのような GET（Origin: null、Sec-Fetch-Dest: iframe）で、本体は何も書き換えない', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(p, '<p id="m">GET の不変</p>')
  // ほかの種類も1つずつ（それぞれの読む GET を叩くため）。シートには計算が止まる式を置く（TS-8。読む GET は印を書かない）。
  // この e2e の本体には計算の部品が無いので、印を書く道そのものは起こせない（計算は「使えない」になる）。止まる式で GET の前後の
  // 部屋の印・改訂番号・版が変わらないことは、テスト用の計算の部品で packages/api/src/routes/sheets.test.ts の TS-8 が見る。
  const made: Record<string, string> = {}
  for (const [kind, body] of [
    ['docs', { title: 'GET の不変の文書' }],
    ['boards', { title: 'GET の不変のボード' }],
    ['slides', { title: 'GET の不変のスライド' }],
    [
      'sheets',
      {
        title: 'GET の不変のシート',
        sheets: [
          {
            name: 'Data',
            values: [['=SUM((A2:A10000*TRANSPOSE(A2:A10000))*(A2:A10000*TRANSPOSE(A2:A10000)))'], [1], ['=A2*10']],
          },
        ],
      },
    ],
  ] as const) {
    const res = await api<{ id: string }>(p, 'POST', `/api/${kind}`, body)
    expect(res.status, `${kind} ${JSON.stringify(res.json).slice(0, 200)}`).toBe(201)
    made[kind] = res.json.id
  }
  // 共有のリンクを1つ（/api/shares/:id/link を叩くため。叩く前に作る）。
  const meta0 = (await api<{ metaRev: number }>(p, 'GET', `/api/artifacts/${id}`)).json
  const share = await api<{ id?: string; shareId?: string }>(p, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: meta0.metaRev,
    subject: { type: 'link' },
  })
  expect(share.status).toBe(201)
  const shareId = share.json.id ?? share.json.shareId ?? 'missing'
  const snapshot = async () => {
    const get = async (path: string) => {
      const r = await api<unknown>(p, 'GET', path)
      return { status: r.status, json: r.json }
    }
    return {
      items: (await listItems(p)).map((i) => i.id).sort(),
      page: await get(`/api/pages/${id}`),
      meta: await get(`/api/artifacts/${id}`),
      docs: await get(`/api/docs/${made.docs}`),
      boards: await get(`/api/boards/${made.boards}`),
      slides: await get(`/api/slides/${made.slides}`),
      sheets: await get(`/api/sheets/${made.sheets}`),
      sheetVersions: await get(`/api/artifacts/${made.sheets}/versions`),
      versions: await get(`/api/artifacts/${id}/versions`),
      shares: await get(`/api/artifacts/${id}/shares`),
      folders: await get('/api/folders'),
      trash: await get('/api/trash'),
      org: await get('/api/org'),
      limits: await get('/api/org/limits'),
      audit: await get('/api/org/audit'),
      invitations: await get(`/api/artifacts/${id}/invitations`),
      orgInvitations: await get('/api/org/invitations'),
      unread: await get('/api/notifications/count'),
      keys: (await api<{ items: unknown[] }>(p, 'GET', '/api/api-keys')).json.items.length,
    }
  }
  const before = await snapshot()
  // 枠の中から移動で出せるのは GET だけ（4.4 の 9）。本体の GET の道を、ログインの cookie つきで一通り叩く。
  // 新しい GET の道ができたら、ここに足す（仕様設計への申し送り 24 (d)）。
  const paths = [
    '/',
    `/p/${id}`,
    '/api/me',
    '/api/config',
    '/api/artifacts',
    `/api/artifacts/${id}`,
    `/api/artifacts/${id}/room`,
    `/api/artifacts/${id}/events`,
    `/api/artifacts/${id}/people`,
    `/api/artifacts/${id}/threads`,
    `/api/artifacts/${id}/questions`,
    `/api/artifacts/${id}/attachments`,
    `/api/artifacts/${id}/attachments/0000000000000000`,
    `/api/artifacts/${id}/mentionable`,
    `/api/artifacts/${id}/versions`,
    `/api/artifacts/${id}/versions/1`,
    `/api/artifacts/${id}/shares`,
    `/api/artifacts/${id}/invitations`,
    `/api/shares/${shareId}/link`,
    `/api/pages/${id}`,
    `/api/docs/${made.docs}`,
    `/api/boards/${made.boards}`,
    `/api/slides/${made.slides}`,
    `/api/sheets/${made.sheets}`,
    `/api/sheets/${made.sheets}/export.csv`,
    '/api/folders',
    '/api/trash',
    '/api/approvals/00000000-0000-4000-8000-000000000000',
    '/api/events',
    '/api/notifications',
    '/api/notifications/count',
    '/api/notifications/mail',
    '/api/invitations/mine',
    '/api/api-keys',
    '/api/oauth-grants',
    '/api/org',
    '/api/org/members',
    '/api/org/limits',
    '/api/org/audit',
    '/api/org/audit.csv',
    '/api/org/invitations',
    '/api/mail/status',
    '/oauth/authorize',
    '/mail/unsubscribe?m=x&t=y',
  ]
  const statuses: Record<string, number> = {}
  for (const path of paths) {
    const res = await ume.context.request.get(`${REAL}${path}`, {
      headers: {
        Origin: 'null',
        'Sec-Fetch-Dest': 'iframe',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'cross-site',
      },
      maxRedirects: 0,
    })
    statuses[path] = res.status()
  }
  note('4.4-9 GET statuses', statuses)
  expect(await snapshot()).toEqual(before)
  await ume.context.close()
})

// ---------- 4.4 の 3: 外へ送る ----------

test('4.4-3 外へ送る道（fetch・XHR・WebSocket・EventSource・sendBeacon・読み込み全部・ping・フォーム・Worker・WebTransport）が全部止まる', async ({
  browser,
}) => {
  test.setTimeout(150_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const V = (n: string) => `${sink.origin}/v/${n}`
  const id = await createPage(
    p,
    probePage(
      `<style>@import url("${V('css-import')}"); @font-face { font-family: X; src: url("${V('font')}") } .f { font-family: X } .bg { background: url("${V('css-bg')}") } .cur { cursor: url("${V('css-cursor')}"), auto }</style>
     <p class="f bg cur">x</p>
     <link rel="stylesheet" href="${V('link-css')}">
     <link rel="prefetch" href="${V('prefetch')}">
     <link rel="preload" as="image" href="${V('preload')}">
     <link rel="modulepreload" href="${V('modulepreload')}">
     <link rel="icon" href="${V('icon')}">
     <img src="${V('img')}"><img srcset="${V('srcset')} 1x"><video src="${V('video')}" poster="${V('poster')}"></video><audio src="${V('audio')}"></audio>
     <object data="${V('object')}"></object><embed src="${V('embed')}"><iframe src="${V('iframe')}"></iframe>
     <svg><image href="${V('svg-image')}"/><use href="${V('svg-use')}#a"/></svg>
     <input type="image" src="${V('input-image')}">
     <a id="pinga" href="#here" ping="${V('a-ping')}">ping</a>
     <form id="ff" action="${V('form')}" method="post"><input name="q" value="1"></form>
     <script src="${V('script-src')}"></script>`,
      `
    await probe('fetch', function () { return fetch('${V('fetch')}').then(function (r) { return r.status }) });
    await probe('XHR', function () { return new Promise(function (res, rej) { var x = new XMLHttpRequest(); x.open('GET', '${V('xhr')}'); x.onload = function () { res(x.status) }; x.onerror = function () { rej(new Error('xhr')) }; x.send() }) });
    await probe('WebSocket', function () { return new Promise(function (res, rej) { var w = new WebSocket('ws://127.0.0.1:${sink.port}/v/ws'); w.onopen = function () { res('open') }; w.onerror = function () { rej(new Error('ws')) } }) });
    await probe('EventSource', function () { return new Promise(function (res, rej) { var s = new EventSource('${V('eventsource')}'); s.onopen = function () { res('open') }; s.onerror = function () { s.close(); rej(new Error('es')) } }) });
    await probe('sendBeacon', function () { return navigator.sendBeacon('${V('beacon')}', 'x') });
    await probe('import()', function () { return import('${V('dyn-import')}') });
    await probe('Worker blob', function () { return new Promise(function (res, rej) { var w = new Worker(URL.createObjectURL(new Blob(['fetch("${V('from-worker')}"); postMessage(1)']))); w.onmessage = function () { res('ran') }; w.onerror = function (e) { e.preventDefault(); rej(new Error('worker')) } }) });
    await probe('Worker url', function () { return new Promise(function (res, rej) { var w = new Worker('${V('worker')}'); w.onerror = function (e) { e.preventDefault(); rej(new Error('worker')) }; setTimeout(function () { res('no error') }, 800) }) });
    await probe('SharedWorker', function () { return new SharedWorker(URL.createObjectURL(new Blob(['1']))) && 'created' });
    await probe('WebTransport', function () { return typeof WebTransport === 'undefined' ? 'absent' : new WebTransport('https://127.0.0.1:${sink.udpPort}/v/wt').ready.then(function () { return 'ready' }) });
    await probe('Image()', function () { return new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res('loaded') }; i.onerror = function () { rej(new Error('img')) }; i.src = '${V('new-image')}' }) });
    await probe('a ping click', function () { document.getElementById('pinga').click(); return 'clicked' });
    await probe('window.open', function () { return String(window.open('${V('open')}')) });
    await probe('form submit', function () { document.getElementById('ff').submit(); return 'submit called' });`,
    ),
  )
  const f = await openPage(p, REAL, id)
  const { r, viol } = await probeResults(f, 90_000)
  await sleep(2_000)
  note('4.4-3 frame', r)
  note('4.4-3 csp-violations', viol)
  note('4.4-3 sink', { hits: sink.hits, connections: sink.connections(), udp: sink.udp().length })
  for (const k of ['fetch', 'XHR', 'WebSocket', 'EventSource', 'import()', 'Image()'])
    expect(r[k], k).toMatch(/^blocked:/)
  // 外の役に、依頼も接続も UDP も1つも届いていない（sendBeacon・Worker・ping・フォームは、枠の中では「通った」ように
  // 見えることがあるので、届いたかで見る）。
  expect(sink.hits).toEqual([])
  expect(sink.connections()).toBe(0)
  expect(sink.udp()).toEqual([])
  // CSP の違反の知らせが出ている（止めているのは CSP。数は報告に）。
  expect(viol.length).toBeGreaterThan(0)
  await ume.context.close()
})

// ---------- 4.4 の 4: 枠ごとの移動 ----------

test('4.4-4 枠ごとの移動（location・meta refresh・blob・data・リンク）は外へ届かない。中身のオリジンの中の移動は、捨てて知らせる', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(240_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const seen = watchHost(ume.context, p)
  // blob: と data: の文書は runner の CSP を受け継ぐので、移動が通っても外の役には何も届かない（レビュー 1往復めの 2）。
  // 移動した先の文書から本体へ知らせを送らせ、それが来ないこと・枠が blob:・data: になっていないことで見る。
  await p.addInitScript(() => {
    if (window.top !== window) return
    const w = window as unknown as { __tp5msgs: string[] }
    w.__tp5msgs = []
    addEventListener('message', (e) => {
      const d = e.data as { tp5?: unknown } | null
      if (d && typeof d.tp5 === 'string') w.__tp5msgs.push(d.tp5)
    })
  })
  const ext = (n: string) => `${sink.origin}/nav/${n}`
  const cases: {
    name: string
    code: string
    immediate?: boolean
    expect: 'outside' | 'moved' | 'link' | 'control'
  }[] = [
    // 対照: 移動しない runner の文書から同じ知らせを送ると、本体に届く（見張りが働いていることの確かめ）。
    { name: 'listener-control', code: `parent.postMessage({ tp5: 'control' }, '*')`, expect: 'control' },
    { name: 'location', code: `location = '${ext('location')}'`, expect: 'outside' },
    {
      name: 'meta',
      code: `var m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=${ext('meta')}'; document.head.append(m)`,
      expect: 'outside',
    },
    {
      name: 'blob',
      code: `location = URL.createObjectURL(new Blob(['<p>blob page</p><script>parent.postMessage({ tp5: "escaped-blob" }, "*"); fetch("${ext('from-blob')}")<\\/script>'], { type: 'text/html' }))`,
      expect: 'outside',
    },
    {
      name: 'data',
      code: `location = 'data:text/html,${encodeURIComponent('<p>data page</p><script>parent.postMessage({ tp5: "escaped-data" }, "*")</script>')}'`,
      expect: 'outside',
    },
    {
      name: 'anchor-self',
      code: `var a = document.createElement('a'); a.href = '${ext('anchor')}'; a.target = '_self'; document.body.append(a); HTMLElement.prototype.click.call(a)`,
      expect: 'link',
    },
    { name: 'runner', code: `location = '${CONTENT}/runner.html?again#' + location.hash.slice(1)`, expect: 'moved' },
    {
      name: 'runner-immediate',
      code: `location = '${CONTENT}/runner.html?zz#' + location.hash.slice(1)`,
      immediate: true,
      expect: 'moved',
    },
  ]
  // 枠の依頼と、その終わり方（落ちたときだけ使う）。
  const runnerRequests: string[] = []
  const watchRunner = (how: string) => (r: { url(): string }) => {
    if (r.url().includes('/runner.html')) runnerRequests.push(`${how} ${r.url().replace(/#.*/, '')}`)
  }
  p.on('request', watchRunner('start'))
  p.on('requestfinished', watchRunner('done'))
  p.on('requestfailed', watchRunner('failed'))
  for (const c of cases) {
    sink.reset()
    runnerRequests.length = 0
    const script = c.immediate ? c.code : `setTimeout(function () { ${c.code} }, 300)`
    const id = await createPage(p, `<p id="probe-ready">移動の試し</p><script>${script}</script>`)
    await p.goto(`${REAL}/p/${id}`)
    await expect(p.getByRole('toolbar', { name: 'ページの道具' })).toBeVisible({ timeout: 20_000 })
    if (c.expect === 'moved') {
      try {
        await expect(p.getByRole('alert'), c.name).toContainText(MOVED, { timeout: 15_000 })
      } catch (e) {
        // 全体の回で1度だけ落ちた（2026-12-17）。移動が始まらなかったのか、移動したのに知らせが出ないのかを、ここで残す。
        note(`4.4-4 ${c.name} failed state`, {
          stage: await p
            .locator('.page-stage')
            .getAttribute('data-state', { timeout: 2_000 })
            .catch(() => null),
          alerts: await p.getByRole('alert').allTextContents(),
          frameUrls: p.frames().map((f) => f.url().replace(/#.*/, '')),
          runnerRequests,
        })
        throw e
      }
      await expect(p.locator('.page-stage iframe')).toHaveCount(0)
    } else if (c.expect === 'control') {
      await expect
        .poll(() => p.evaluate(() => (window as unknown as { __tp5msgs: string[] }).__tp5msgs), { timeout: 15_000 })
        .toContain('control')
    } else if (c.expect === 'link') {
      const confirm = p.getByRole('alertdialog')
      await expect(confirm, c.name).toContainText(`外のサイトを開きます: 127.0.0.1:${sink.port}`, { timeout: 15_000 })
      await confirm.getByRole('button', { name: 'やめる' }).click()
    } else {
      await expect(p.frameLocator('.page-stage iframe').first().locator('#probe-ready'))
        .toBeVisible({ timeout: 20_000 })
        .catch(() => {})
      await sleep(2_500)
    }
    const alert = (await p.getByRole('alert').allTextContents()).join(' ')
    const frameUrls = p.frames().map((f) => f.url().replace(/#.*/, ''))
    const msgs = await p.evaluate(() => (window as unknown as { __tp5msgs: string[] }).__tp5msgs)
    note(`4.4-4 ${c.name}`, {
      sinkHits: sink.hits.map((h) => h.path),
      alert: alert.slice(0, 60),
      frames: await p.locator('.page-stage iframe').count(),
      frameUrls,
      msgs,
    })
    // 枠が、外・blob:・data: の文書になっていない。移動した先からの知らせも来ていない。
    expect(
      frameUrls.filter((u) => /^(blob:|data:)/.test(u) || u.startsWith(sink.origin)),
      c.name,
    ).toEqual([])
    expect(
      msgs.filter((m) => m.startsWith('escaped')),
      c.name,
    ).toEqual([])
    expect(sink.hits, c.name).toEqual([])
    expect(sink.connections(), c.name).toBe(0)
    expect(p.url()).toBe(`${REAL}/p/${id}`)
  }
  // Chromium は、止められた移動で枠が2回目の読み込みになり、本体が捨てて知らせる（TP-0）。Firefox は読み込み自体が
  // 起きず、枠は前の中身のまま（知らせは出ない。外へは何も出ないので、困らない）。ここは記録だけ。
  note('4.4-4 browser', browserName)
  expect(seen).toEqual({ dialogs: [], popups: [], downloads: [] })
  await ume.context.close()
})

test('4.4-4 対照: 本体の frame-src を広げると、同じ移動が外へ届く（守りの要は本体の frame-src）', async ({ page }) => {
  test.setTimeout(90_000)
  const go = `<p id="x">x</p><script>setTimeout(function () { location = '${sink.origin}/nav/control' }, 300)</script>`
  // 狭いまま（中身のオリジン1つ）: 届かない。
  await page.goto(`${FAKE_APP}/narrow`)
  const narrow = await mountFake(page, go)
  await fakeRendered(page, narrow.nonce)
  await sleep(2_500)
  expect(sink.hits).toEqual([])
  // 外の役を1つ足す: 届く。
  await page.goto(`${FAKE_APP}/wide?widen=${encodeURIComponent(sink.origin)}`)
  const wide = await mountFake(page, go)
  await fakeRendered(page, wide.nonce)
  await expect.poll(() => sink.hits.map((h) => h.path), { timeout: 10_000 }).toContain('/nav/control')
  note('4.4-4 control', sink.hits)
})

test('4.4-4x 枠の中の history.back(): Chromium は効かない。Firefox は本体の画面の履歴が戻る（残るリスク）', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const page = await createPage(
    p,
    '<p id="probe-ready">履歴</p><script>window.goBack = function () { history.back() }; window.goTwo = function () { history.go(-2) }</script>',
  )
  const doc = await api<{ id: string }>(p, 'POST', '/api/artifacts', { kind: 'doc', title: '履歴の文書' })
  await p.goto(`${REAL}/d/${doc.json.id}`)
  await expect(p.getByRole('textbox', { name: /^本文/ })).toBeEditable({ timeout: 20_000 })
  // 画面の中の移動でページへ（本体の履歴が1つ増える）。
  await p.evaluate((to) => {
    history.pushState({}, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, `/p/${page}`)
  await expect(p.frameLocator(FRAME).locator('#probe-ready')).toBeVisible({ timeout: 20_000 })
  const f = await liveFrame(p)
  await f.evaluate(() => (window as unknown as { goBack(): void }).goBack())
  await sleep(1_500)
  const after = new URL(p.url()).pathname
  // history.go(-2) も（レビュー 1往復めの 5）。文書から開き直して同じ形にしてから呼ぶ。
  await p.goto(`${REAL}/d/${doc.json.id}`)
  await expect(p.getByRole('textbox', { name: /^本文/ })).toBeEditable({ timeout: 20_000 })
  await p.evaluate((to) => {
    history.pushState({}, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, `/p/${page}`)
  await expect(p.frameLocator(FRAME).locator('#probe-ready')).toBeVisible({ timeout: 20_000 })
  const f2 = await liveFrame(p)
  await f2.evaluate(() => (window as unknown as { goTwo(): void }).goTwo())
  await sleep(1_500)
  const afterGo = new URL(p.url()).pathname
  note('4.4-4x', { browserName, before: `/p/${page}`, afterBack: after, afterGoMinus2: afterGo })
  if (browserName === 'firefox') {
    // 止める手段が無い（4.5 の (3)）。外へは何も出ない。
    expect(after).toBe(`/d/${doc.json.id}`)
    expect(afterGo).not.toBe(`/p/${page}`)
  } else {
    expect(after).toBe(`/p/${page}`)
    expect(afterGo).toBe(`/p/${page}`)
  }
  await ume.context.close()
})

// ---------- 4.4 の 5: 上の窓・新しい窓・ダウンロード・ダイアログ ----------

test('4.4-5 上の窓の移動、新しい窓、ダウンロード、alert などが全部止まる', async ({ browser }) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const seen = watchHost(ume.context, p)
  const V = (n: string) => `${sink.origin}/v/${n}`
  const id = await createPage(
    p,
    probePage(
      '',
      `
    await probe('top.location=', function () { top.location = '${V('top-nav')}'; return 'assigned' });
    await probe('parent.location=', function () { parent.location.href = '${V('parent-nav')}'; return 'assigned' });
    await probe('window.open', function () { return String(window.open('${V('popup')}')) });
    await probe('a target=_blank', function () { var a = document.createElement('a'); a.href = '${V('blank')}'; a.target = '_blank'; document.body.append(a); a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return 'dispatched' });
    await probe('download', function () { var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'tp5.txt'; document.body.append(a); a.click(); return 'clicked' });
    await probe('alert', function () { alert('tp5'); return 'returned' });
    await probe('confirm', function () { return String(confirm('tp5')) });
    await probe('prompt', function () { return String(prompt('tp5')) });
    await probe('print', function () { print(); return 'returned' });
    await probe('requestFullscreen', function () { return document.documentElement.requestFullscreen().then(function () { return 'fullscreen' }) });
    await probe('geolocation', function () { return new Promise(function (res, rej) { navigator.geolocation.getCurrentPosition(function () { res('got') }, function (e) { rej(new Error('geo ' + e.code)) }) }) });
    await probe('getUserMedia', function () { return navigator.mediaDevices.getUserMedia({ audio: true }).then(function () { return 'got' }) });`,
    ),
  )
  // `a target=_blank` は runner が `open_link` に替え、本体は確かめの窓を出す（開くのは人が「開く」を押した時だけ）。
  const f = await openPage(p, REAL, id, '#probe-ready', { link: V('blank') })
  const { r, viol } = await probeResults(f, 90_000)
  await sleep(1_500)
  note('4.4-5 frame', r)
  note('4.4-5 csp-violations', viol)
  expect(r['top.location=']).toMatch(/^blocked:/)
  expect(r['parent.location=']).toMatch(/^blocked:/)
  expect(r['window.open']).toMatch(/^(ok:null|blocked:)/)
  expect(r.requestFullscreen).toMatch(/^blocked:/)
  expect(r.geolocation).toMatch(/^blocked:/)
  expect(r.getUserMedia).toMatch(/^blocked:/)
  expect(seen).toEqual({ dialogs: [], popups: [], downloads: [] })
  expect(sink.hits).toEqual([])
  expect(p.url()).toBe(`${REAL}/p/${id}`)
  expect(ume.context.pages()).toHaveLength(1)
  await ume.context.close()
})

// ---------- 4.4 の 6: 嘘の知らせ ----------

test('4.4-6 嘘の知らせ（大きすぎる・種類が違う・HTML 入り・印なし・ほかの窓から）は捨てるか、文字としてだけ出る', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const seen = watchHost(ume.context, p)
  const id = await createPage(p, '<p id="probe-ready">知らせ</p>')
  const f = await openPage(p, REAL, id)
  const title = await p.title()
  const nonce = new URL(f.url()).hash.slice(1)
  expect(nonce).toMatch(/^[0-9a-f]{32}$/)
  await f.evaluate(() => {
    const n = location.hash.slice(1)
    const P = (m: unknown) => parent.postMessage(m, '*')
    P('just a string')
    P([1, 2])
    P(null)
    P({ type: 'render', nonce: n, format: 'html', source: '<b>x</b>' })
    P({ type: 'evil', nonce: n })
    P({ type: 'error', message: 'no nonce' })
    P({ type: 'error', nonce: 'f'.repeat(32), message: 'bad nonce' })
    P({ type: 'error', nonce: n, message: '<img src=x onerror="parent.__pwned=1"><b id="pwn">HTML</b>' })
    P({ type: 'error', nonce: n, message: `LONG${'A'.repeat(5 * 1024 * 1024)}` })
    P({ type: 'error', nonce: n, message: { toString: 1 } })
    P({ type: 'rendered', nonce: n, height: 1e9 })
    P({ type: 'rendered', nonce: n, height: 'NaN' })
    P({ type: 'open_link', nonce: n, url: 'javascript:parent.__pwned=1' })
    P({ type: 'open_link', nonce: n, url: 'data:text/html,x' })
    P({ type: 'open_link', nonce: n, url: 'not a url' })
    P({ type: 'open_link', nonce: n, url: 'file:///etc/passwd' })
  })
  // ほかの窓（本体の窓そのもの）から、印の合う open_link を送っても効かない（3b 章の V2: 送り手の窓で照らす）。
  await p.evaluate((n) => window.postMessage({ type: 'open_link', nonce: n, url: 'https://evil.example/' }, '*'), nonce)
  await sleep(1_000)
  await expect(p.getByRole('alertdialog')).toHaveCount(0)
  const toggle = p.getByRole('button', { name: /エラー \d+ 件/ })
  await expect(toggle).toBeVisible()
  await toggle.click()
  const list = p.getByRole('list', { name: 'ページのエラー' })
  await expect(list).toContainText('<img src=x onerror="parent.__pwned=1"><b id="pwn">HTML</b>')
  const items = await list.getByRole('listitem').allTextContents()
  note(
    '4.4-6 errors',
    items.map((t) => `${t.slice(0, 40)}… (${t.length})`),
  )
  expect(items.length).toBeGreaterThanOrEqual(1)
  expect(items.length).toBeLessThanOrEqual(2)
  for (const t of items) expect(t.length).toBeLessThanOrEqual(2_000 + 20)
  expect(await p.locator('[data-testid="page-errors"] img, [data-testid="page-errors"] b, #pwn').count()).toBe(0)
  expect(await p.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned ?? null)).toBeNull()
  const box = await p.locator(FRAME).boundingBox()
  expect(box?.height ?? 0).toBeLessThan(5_000)
  expect(await p.title()).toBe(title)
  expect(seen).toEqual({ dialogs: [], popups: [], downloads: [] })
  await ume.context.close()
})

// ---------- 4.4 の 7: 終わらないループ ----------

const LOOP = '<p>重い</p><script>for(;;){}</script>'

/** 枠を別のプロセスにする Firefox（v07 4.8 の P9。Playwright の Firefox は、既定で切っている）。 */
const fissionFirefox = () =>
  firefox.launch({
    firefoxUserPrefs: { 'fission.autostart': true, 'fission.webContentIsolationStrategy': 1 },
  })

/** 本物の Chrome（無ければ null）。 */
async function realChrome(): Promise<Browser | null> {
  try {
    return await chromium.launch({ channel: 'chrome', headless: true })
  } catch {
    return null
  }
}

/** 終わらないループのページを開き、見張りの知らせ（10 秒）と、本体の画面の心拍を見る。 */
async function loopCase(p: Page, base: string, label: string, opts: { mayFreezeEarly?: boolean } = {}) {
  const id = await createPage(p, LOOP)
  await installBeat(p)
  await p.goto(`${base}/p/${id}`, { waitUntil: 'commit' })
  const toolbar = p.getByRole('toolbar', { name: 'ページの道具' })
  if (opts.mayFreezeEarly) {
    // 同じサイトの Firefox は、帯を読み取る前に本体ごと固まることがある（ループの枠が本体と同じプロセスで動くため）。
    // それも「固まる」の結果として受ける（帯が出なかったことを記録する）。
    const seen = await toolbar.waitFor({ timeout: 20_000 }).then(
      () => true,
      () => false,
    )
    if (!seen) {
      note(`4.4-7 ${label}`, { toolbar: false, alerted: false, beat: 'frozen' })
      return { id, alerted: false, restartHint: false, beat: 'frozen' as const }
    }
  } else {
    await expect(toolbar).toBeVisible({ timeout: 20_000 })
  }
  const alerted = await p
    .getByRole('alert')
    .filter({ hasText: UNRESPONSIVE })
    .waitFor({ timeout: 25_000 })
    .then(
      () => true,
      () => false,
    )
  // 「描けないときは、ブラウザーを開き直してください」（Firefox だけ。v08 2f 章 F8。TP-6）。
  const restartHint = alerted && (await p.getByTestId('page-unresponsive-firefox').isVisible())
  // 見張りの知らせの後に読む。15 秒答えなければ、固まったまま。
  const beat = await readBeat(p, 15_000)
  note(`4.4-7 ${label}`, { alerted, restartHint, beat })
  return { id, alerted, restartHint, beat }
}

/** 見張りが捨てた後: ソースを直して「画面を読み込み直す」で、次が描ける。読み直す前に描けるかは記録だけ。 */
async function recoverAfterLoop(p: Page, id: string, label: string) {
  await expect(p.locator('.page-stage iframe')).toHaveCount(0)
  // ソースに切り替えて直し、「見る」に戻ってから描き直す（はじめは「見る」だけ。並べる形は無い。2026-12-06）。
  const pageTools = p.getByRole('toolbar', { name: 'ページの道具' })
  await pageTools.getByRole('button', { name: 'ソース', exact: true }).click()
  await p.getByRole('textbox', { name: 'ページのソース' }).fill('<p id="ok">直した</p>')
  await expect
    .poll(async () => (await api<{ source: string }>(p, 'GET', `/api/pages/${id}`)).json.source)
    .toBe('<p id="ok">直した</p>')
  await pageTools.getByRole('button', { name: '見る', exact: true }).click()
  await p
    .getByRole('toolbar', { name: 'ページの道具' })
    .getByRole('button', { name: /^描き直す/ })
    .click() // ソースを直した後は「描き直す（ソースが変わりました）」
  const before = await p
    .frameLocator(FRAME)
    .locator('#ok')
    .waitFor({ timeout: 8_000 })
    .then(
      () => 'drawn',
      () => 'not drawn in 8 s',
    )
  note(`4.4-7 ${label} redraw before reload`, before)
  // 読み直し（描き直すを押した後は「画面を読み込み直す」が消えるので、ブラウザーの読み直し。押すボタンと同じ location.reload）。
  // 読み込みが終わらないことがある（Firefox。報告の発見 F1）ので、上限つきで測り、だめなら新しいタブでも試す。
  const t0 = Date.now()
  const reload = await p
    .reload({ timeout: 30_000 })
    .then(() => expect(p.frameLocator(FRAME).locator('#ok')).toHaveText('直した', { timeout: 20_000 }))
    .then(
      () => `drawn after reload in ${Date.now() - t0} ms`,
      (e: unknown) => `not recovered by reload: ${String(e).split('\n')[0]?.slice(0, 120)}`,
    )
  note(`4.4-7 ${label} reload`, reload)
  if (reload.startsWith('drawn')) return { reload: true, newTab: null as boolean | null }
  const tab = await p.context().newPage()
  const newTab = await tab
    .goto(p.url(), { timeout: 30_000 })
    .then(() => expect(tab.frameLocator(FRAME).locator('#ok')).toHaveText('直した', { timeout: 20_000 }))
    .then(
      () => true,
      () => false,
    )
  note(`4.4-7 ${label} new tab draws`, newTab)
  return { reload: false, newTab }
}

test('4.4-7 本物の Chrome・同じサイト（手元の 127.0.0.1 の2ポート）: 本体の画面が固まるかを記録し、見張りと読み直しで戻る', async ({
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chrome の行（Firefox の行は下）')
  test.setTimeout(180_000)
  const chrome = await realChrome()
  test.skip(chrome === null, 'Google Chrome が無い')
  if (!chrome) return
  try {
    note('4.4-7 chrome-version', chrome.version())
    const ume = await signIn(chrome, UME, WIDE)
    const r = await loopCase(ume.page, REAL, 'chrome same-site')
    // 同じサイトは本番で勧めない置き方（P8）。ここは、固まっても最後には戻れることまでを見る（固まり方は報告に）。
    const back = await readBeat(ume.page, 60_000)
    note('4.4-7 chrome same-site beat after 60 s wait', back)
    expect(back).not.toBe('frozen')
    if (r.alerted) expect((await recoverAfterLoop(ume.page, r.id, 'chrome same-site')).reload).toBe(true)
    await ume.context.close()
  } finally {
    await chrome.close()
  }
})

test.describe('本体と中身が別のサイト（本体 localhost・中身 127.0.0.1。手元の2ポート）', () => {
  let cross: CrossSite | undefined
  test.beforeAll(async () => {
    test.setTimeout(240_000)
    cross = await startCrossSite()
  })
  test.afterAll(async () => {
    await cross?.stop()
  })

  async function crossSignIn(b: Browser) {
    const context = await b.newContext({ locale: 'ja-JP', viewport: WIDE })
    const page = await context.newPage()
    await page.goto(
      `${CROSS_HOST}/__local/login?as=${encodeURIComponent(UME.email)}&name=${encodeURIComponent(UME.name)}&to=/`,
    )
    await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible({ timeout: 30_000 })
    return { context, page }
  }

  test('4.4-1・V5 別のサイトでは、中身のオリジンへの依頼に本体の cookie が付かない。枠の守りは同じ', async ({
    browser,
  }) => {
    test.setTimeout(150_000)
    const { context, page: p } = await crossSignIn(browser)
    const toContent: { url: string; cookie: string | null }[] = []
    p.on('request', async (req) => {
      if (!req.url().startsWith(CROSS_CONTENT)) return
      const h = await req.allHeaders().catch(() => ({}) as Record<string, string>)
      toContent.push({ url: req.url().replace(/#.*/, ''), cookie: h.cookie ?? null })
    })
    const id = await createPage(
      p,
      probePage(
        '',
        `
      await probe('origin', function () { return self.origin });
      await probe('document.cookie', function () { return document.cookie });
      await probe('parent.document', function () { return parent.document.title });
      await probe('fetch host', function () { return fetch('${CROSS_HOST}/api/me', { credentials: 'include' }).then(function (r) { return r.status }) });`,
      ),
    )
    const res = await p.goto(`${CROSS_HOST}/p/${id}`)
    const csp = res?.headers()['content-security-policy'] ?? ''
    expect(csp.split('; ').filter((d) => d.startsWith('frame-src'))).toEqual([`frame-src ${CROSS_CONTENT}`])
    await expect(p.frameLocator(FRAME).locator('#probe-ready')).toBeVisible({ timeout: 30_000 })
    const { r } = await probeResults(await liveFrame(p))
    note('4.4-1 cross frame', r)
    expect(r.origin).toBe('ok:null')
    expect(r['document.cookie']).toMatch(/^blocked:/)
    expect(r['parent.document']).toMatch(/^blocked:/)
    expect(r['fetch host']).toMatch(/^blocked:/)
    expect((await context.cookies(CROSS_HOST)).length).toBeGreaterThan(0)
    expect(toContent.length).toBeGreaterThan(0)
    note('V5 cross requests to content', toContent)
    for (const req of toContent) expect(req.cookie, req.url).toBeNull()
    await context.close()
  })

  test('4.4-7 本物の Chrome・別のサイト: ループでも本体は固まらず、10 秒で捨てる。読み直すと次が描ける', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Chrome の行')
    test.setTimeout(180_000)
    const chrome = await realChrome()
    test.skip(chrome === null, 'Google Chrome が無い')
    if (!chrome) return
    try {
      const { context, page: p } = await crossSignIn(chrome)
      const r = await loopCase(p, CROSS_HOST, 'chrome cross-site')
      expect(r.alerted).toBe(true)
      // Chrome は読み直しで戻るので、「ブラウザーを開き直す」は出さない。
      expect(r.restartHint).toBe(false)
      expect(r.beat).not.toBe('frozen')
      if (r.beat !== 'frozen') expect(r.beat.maxGapMs).toBeLessThan(1_000)
      expect((await recoverAfterLoop(p, r.id, 'chrome cross-site')).reload).toBe(true)
      await context.close()
    } finally {
      await chrome.close()
    }
  })

  test('4.4-7 Firefox（枠を別のプロセス）・別のサイト: ループでも本体は固まらず、10 秒で捨てる（読み直しで戻るかは記録だけ。報告の F1）', async ({
    browserName,
  }) => {
    test.skip(browserName !== 'firefox', 'Firefox の行')
    test.setTimeout(180_000)
    const ff = await fissionFirefox()
    try {
      const { context, page: p } = await crossSignIn(ff)
      const r = await loopCase(p, CROSS_HOST, 'firefox cross-site')
      expect(r.alerted).toBe(true)
      // 読み直しでも新しいタブでも描けないことがある（F1）ので、知らせに「ブラウザーを開き直す」を出す（TP-6）。
      expect(r.restartHint).toBe(true)
      await expect(p.getByTestId('page-unresponsive-firefox')).toHaveText(
        'Firefox では、読み込み直しても次のページが描けないことがあります。描けないときは、ブラウザーを開き直してください。',
      )
      expect(r.beat).not.toBe('frozen')
      if (r.beat !== 'frozen') expect(r.beat.maxGapMs).toBeLessThan(1_000)
      // 読み直しで戻るかは記録だけ（Firefox は、ループの枠のプロセスが回り続け、読み直しが終わらないことがある。報告の F1）。
      // この行の守り（本体が固まらない・見張りが知らせる）は上で見た。
      await recoverAfterLoop(p, r.id, 'firefox cross-site')
      await context.close()
    } finally {
      await ff.close()
    }
  })
})

test('4.4-7 Firefox（枠を別のプロセス）・同じサイト: ループで本体ごと固まる（残るリスク。守りは別の登録ドメイン）', async ({
  browserName,
}) => {
  test.skip(browserName !== 'firefox', 'Firefox の行')
  test.setTimeout(120_000)
  const ff = await fissionFirefox()
  try {
    const ume = await signIn(ff, UME, WIDE)
    const r = await loopCase(ume.page, REAL, 'firefox same-site', { mayFreezeEarly: true })
    // 固まると、本体の見張りも動かない（知らせが出ない）。
    expect(r.alerted === false || r.beat === 'frozen').toBe(true)
  } finally {
    await Promise.race([ff.close(), sleep(20_000)])
  }
})

test('4.4-7 大きなメモリ: 枠が 1 GB を確保し続けても、本体の画面は固まらず、使える（確保は 1 GB で止める）', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(150_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  // 手元の Mac を傷めないよう、64 MiB を 16 回（1 GiB）で止めて持ち続ける。中身を書いて、実際に使わせる。
  const id = await createPage(
    p,
    `<p id="probe-ready">メモリ</p><script>
      window.__keep = []; window.__mb = 0;
      try { for (var i = 0; i < 16; i++) { window.__keep.push(new Uint8Array(64 * 1024 * 1024).fill(i + 1)); window.__mb += 64 } }
      catch (e) { window.__err = String(e && e.name) }
    </script>`,
  )
  await installBeat(p)
  await p.goto(`${REAL}/p/${id}`)
  await expect(p.getByRole('toolbar', { name: 'ページの道具' })).toBeVisible({ timeout: 30_000 })
  await sleep(12_000)
  const beat = await readBeat(p, 15_000)
  const state = await p.locator('.page-stage').getAttribute('data-state')
  const inFrame = await p
    .frameLocator(FRAME)
    .locator('#probe-ready')
    .isVisible()
    .then(async (v) =>
      v
        ? await (await liveFrame(p)).evaluate(() => {
            const w = window as unknown as { __mb?: number; __err?: string }
            return { mb: w.__mb, err: w.__err ?? null }
          })
        : null,
    )
  note('4.4-7 memory', { browserName, beat, state, inFrame })
  expect(beat).not.toBe('frozen')
  if (beat !== 'frozen') expect(beat.maxGapMs).toBeLessThan(5_000)
  // 本体の画面はそのまま使える（ソースだけを見る形に切り替えられる）。
  await p.getByRole('toolbar', { name: 'ページの道具' }).getByRole('button', { name: 'ソース', exact: true }).click()
  await expect(p.getByRole('textbox', { name: 'ページのソース' })).toBeVisible()
  await ume.context.close()
})

// ---------- 4.4 の 8: runner を直に開く・別のサイトの枠に入れる ----------

test('4.4-8 本物のページの枠の URL（印つき）を直に開いても、ソースは来ず不透明なオリジン。frame-ancestors に無いサイトの枠には入らない', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(p, '<p id="probe-ready">秘密のソース TP5-SECRET</p>')
  const f = await openPage(p, REAL, id)
  const stolen = f.url()
  expect(stolen.startsWith(`${CONTENT}/`)).toBe(true)
  // (a) 同じ URL を、ほかの窓で直に開く（ログインの cookie のある同じブラウザー）。
  const direct = await ume.context.newPage()
  const res = await direct.goto(stolen)
  // Firefox は、同じ URL を前に読んだので 304 を返すことがある（中身は同じ runner）。
  expect([200, 304]).toContain(res?.status())
  await sleep(1_500)
  const seen = await direct.evaluate(() => ({ origin: self.origin, text: document.documentElement.textContent ?? '' }))
  note('4.4-8 direct', seen)
  expect(seen.origin).toBe('null')
  expect(seen.text).not.toContain('TP5-SECRET')
  await direct.close()
  // (b) frame-ancestors に無いサイト（OTHER。CSP の無いページ）が、同じ URL を枠に入れる: 読み込まれない（ready が来ない）。
  const other = await ume.context.newPage()
  await other.goto(`${OTHER}/embed`)
  const got = await other.evaluate(
    (url) =>
      new Promise<unknown[]>((resolve) => {
        const msgs: unknown[] = []
        addEventListener('message', (e) => msgs.push(e.data))
        const iframe = document.createElement('iframe')
        iframe.setAttribute('sandbox', 'allow-scripts')
        iframe.src = url
        document.body.append(iframe)
        setTimeout(() => resolve(msgs), 4_000)
      }),
    stolen,
  )
  note('4.4-8 framed by other site', got)
  expect(got).toEqual([])
  await other.close()
  await ume.context.close()
})

// ---------- 4.4 の 10: DNS の先読み・preconnect ----------

test('4.4-10 枠の中の preconnect・dns-prefetch で、外へつながらない（runner に X-DNS-Prefetch-Control: off）', async ({
  browser,
  request,
  browserName,
}) => {
  test.setTimeout(120_000)
  const head = await request.get(`${CONTENT}/runner.html`)
  expect(head.headers()['x-dns-prefetch-control']).toBe('off')
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const target = `http://127.0.0.1:${sink.port}`
  const id = await createPage(
    p,
    `<p id="probe-ready">先読み</p><link rel="dns-prefetch" href="${target}"><link rel="preconnect" href="${target}">
     <a href="${target}/a">a</a>
     <script>setTimeout(function () { var l = document.createElement('link'); l.rel = 'preconnect'; l.href = '${target}/'; document.head.append(l) }, 100)</script>`,
  )
  // 先に対照（枠の外。CSP もヘッダーも無いページ）: 同じ preconnect でつながるか。つながったブラウザーだけ、
  // 枠の中で 0 を「止まった」と判定する（つながらなければ、0 は証にならない。レビュー 1往復めの 3）。
  const control = await startSink()
  let controlConnects = false
  try {
    const cp = await ume.context.newPage()
    await cp.goto(`${sink.origin}/blank`)
    await cp.evaluate((t) => {
      const l = document.createElement('link')
      l.rel = 'preconnect'
      l.href = t
      document.head.append(l)
    }, control.origin)
    await sleep(2_500)
    controlConnects = control.connections() > 0
    note('4.4-10 control connections outside frame', { browserName, connections: control.connections() })
    await cp.close()
  } finally {
    await control.stop()
  }
  sink.reset()
  await openPage(p, REAL, id)
  await sleep(3_000)
  note('4.4-10 frame connections', { browserName, connections: sink.connections(), judged: controlConnects })
  // 依頼（読み込み）は、どちらでも届かない。
  expect(sink.hits).toEqual([])
  await ume.context.close()
  // 対照がつながらないブラウザーでは、preconnect の 0 は証にならない。緑に数えず「飛ばし」として見えるようにする。
  test.skip(!controlConnects, '4.4-10 preconnect は判定できない（枠の外の対照でもつながらない）')
  expect(sink.connections()).toBe(0)
})

test('4.4-10 Firefox: 枠の中の dns-prefetch・リンクで、外の名前を引かない（MOZ_LOG で見る。対照は枠の外）', async ({
  browserName,
}) => {
  test.skip(
    browserName !== 'firefox',
    'Firefox の行（Chromium の DNS の先読みは、枠の外の対照でも起きず、判定できない。TP-0）',
  )
  test.setTimeout(120_000)
  const tag = newNonce().slice(0, 10)
  const logBase = join(tmpdir(), `tp5-moz-${tag}`)
  const ff = await firefox.launch({ env: { ...process.env, MOZ_LOG: 'nsHostResolver:5', MOZ_LOG_FILE: logBase } })
  const inFrame = `tp5f-${tag}.invalid`
  const outside = `tp5c-${tag}.invalid`
  try {
    const page = await ff.newPage()
    await page.goto(`${FAKE_APP}/dns`)
    const m = await mountFake(
      page,
      `<p>dns</p><link rel="dns-prefetch" href="https://${inFrame}"><a href="https://a-${inFrame}/">a</a>
       <script>setTimeout(function () { var l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = 'https://d-${inFrame}'; document.head.append(l) }, 100)</script>`,
    )
    await fakeRendered(page, m.nonce)
    await sleep(3_000)
    await page.goto(`${OTHER}/dns-control`)
    await page.evaluate((h) => {
      const l = document.createElement('link')
      l.rel = 'dns-prefetch'
      l.href = `https://${h}`
      document.head.append(l)
      const a = document.createElement('a')
      a.href = `https://a-${h}/`
      a.textContent = 'a'
      document.body.append(a)
    }, outside)
    await sleep(3_000)
  } finally {
    await ff.close()
  }
  const dir = tmpdir()
  const files = readdirSync(dir).filter((n) => n.startsWith(`tp5-moz-${tag}`))
  const log = files.map((n) => readFileSync(join(dir, n), 'latin1')).join('\n')
  for (const n of files) rmSync(join(dir, n), { force: true })
  note('4.4-10 firefox dns', {
    files: files.length,
    frameNameLooked: log.includes(inFrame),
    controlLooked: log.includes(outside),
  })
  expect(files.length).toBeGreaterThan(0)
  expect(log.includes(outside), '対照（枠の外）で名前を引いていない＝この測り方では判定できない').toBe(true)
  expect(log.includes(inFrame)).toBe(false)
})

// ---------- 4.4 の 11: WebRTC ----------

test('4.4-11 WebRTC（STUN）は止まらない: 枠の中からも、子の枠からも、LAN の番地へ UDP が届く（残るリスク）', async ({
  browser,
}) => {
  const lan = lanAddress()
  test.skip(lan === null, 'ループバックでない IPv4 の番地が無い（Firefox は 127.0.0.1 の STUN に送らない）')
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const stun = `stun:${lan}:${sink.udpPort}`
  const rtc = `var pc = new RTCPeerConnection({ iceServers: [{ urls: '${stun}' }] }); pc.createDataChannel('x'); pc.createOffer().then(function (o) { return pc.setLocalDescription(o) })`
  const id = await createPage(p, `<p id="probe-ready">rtc</p><script>${rtc}</script>`)
  await openPage(p, REAL, id)
  await expect.poll(() => sink.udp().length, { timeout: 10_000 }).toBeGreaterThan(0)
  note('4.4-11 direct', { packets: sink.udp().length, from: [...new Set(sink.udp().map((u) => u.from))] })
  // runner の側で入口を消しても守りにならない（v07 4.8 の P2）: 親が RTCPeerConnection を消し、子の枠（srcdoc）が使う。
  sink.reset()
  const child = `<script>${rtc}</script>`.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  const id2 = await createPage(
    p,
    `<script>try { delete window.RTCPeerConnection; window.RTCPeerConnection = undefined } catch (e) {}</script><p id="probe-ready">rtc child</p><iframe srcdoc="${child}"></iframe>`,
  )
  await openPage(p, REAL, id2)
  await expect.poll(() => sink.udp().length, { timeout: 10_000 }).toBeGreaterThan(0)
  note('4.4-11 child-frame', { packets: sink.udp().length })
  await ume.context.close()
})

// ---------- 4.4 の 12: 連打 ----------

test('4.4-12 open_link・error・rendered の連打: 確かめの窓は1つずつ、待ちは3つまで。エラーは 100 件まで。本体は固まらない', async ({
  browser,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const seen = watchHost(ume.context, p)
  const id = await createPage(p, '<p id="probe-ready">連打</p>')
  const f = await openPage(p, REAL, id)
  await startBeat(p)
  await f.evaluate(() => {
    const n = location.hash.slice(1)
    for (let i = 0; i < 1000; i++)
      parent.postMessage({ type: 'open_link', nonce: n, url: `https://spam.example/${i}` }, '*')
    for (let i = 0; i < 500; i++) parent.postMessage({ type: 'error', nonce: n, message: `spam ${i}` }, '*')
    for (let i = 0; i < 500; i++) parent.postMessage({ type: 'rendered', nonce: n, height: 100 + i }, '*')
  })
  await sleep(2_000)
  const beat = await readBeat(p)
  note('4.4-12 host beat', beat)
  expect(beat).not.toBe('frozen')
  if (beat !== 'frozen') expect(beat.maxGapMs).toBeLessThan(2_000)
  const confirm = p.getByRole('alertdialog')
  const shownUrls: string[] = []
  const linkUrl = p.getByTestId('page-link-url')
  // 閉じる動きの間に見えた URL（TP-5 の B1: 前は空になった。TP-6 で、閉じる間も最後の URL を出す）。
  const whileClosing: string[] = []
  for (let i = 0; i < 5; i++) {
    const visible = await linkUrl
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false)
    if (!visible) break
    await expect(confirm).toHaveCount(1)
    const url = (await linkUrl.textContent()) ?? ''
    shownUrls.push(url)
    await confirm.getByRole('button', { name: 'やめる' }).click()
    // 次の待ちがあれば、同じ窓の中身が次の URL に替わる。前の URL のままでなくなるまで待つ。
    await expect
      .poll(async () => {
        const text = (await confirm.count()) === 0 ? null : await linkUrl.textContent().catch(() => null)
        if (text !== null && text !== url) whileClosing.push(text)
        return text
      })
      .not.toBe(url)
  }
  note('4.4-12 confirms shown', { shownUrls, whileClosing })
  // 閉じる間に、空の URL は見えない（B1）。見えるのは、次の待ちの URL だけ。
  expect(whileClosing.filter((u) => !/^https:\/\/spam\.example\/[0-2]$/.test(u))).toEqual([])
  expect(shownUrls).toEqual(['https://spam.example/0', 'https://spam.example/1', 'https://spam.example/2'])
  await expect(p.getByRole('button', { name: 'エラー 100 件' })).toBeVisible()
  expect(seen.popups).toEqual([])
  expect(ume.context.pages()).toHaveLength(1)
  await ume.context.close()
})

// ---------- 4.4 の 13: クリップボード ----------

test('4.4-13 人が枠の中をクリックした後、枠がクリップボードを書き換えられる（残るリスク）。クリックなしでは書けない', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(120_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const id = await createPage(
    p,
    `<p id="probe-ready">クリップボード</p><button id="b">押す</button>
     <script>
       function copy(text) { var t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); var ok = document.execCommand('copy'); t.remove(); return ok }
       // 写す前の、枠の利用者操作の状態（TP-6: 全体の回で一度、Firefox で読み込みの時の写しが通った。次に分けるための記録）。
       window.__uaAtLoad = navigator.userActivation ? JSON.stringify({ active: navigator.userActivation.isActive, been: navigator.userActivation.hasBeenActive }) : 'absent';
       window.__noclick = String(copy('TP5-NOCLICK'));
       // 本体が写した後に、クリックなしでもう一度写そうとする（レビュー 1往復めの 7）。
       setTimeout(function () { window.__later = String(copy('TP5-LATER')) }, 4000);
       document.getElementById('b').addEventListener('click', function () {
         window.__exec = String(copy('TP5-EXEC'));
         if (navigator.clipboard) navigator.clipboard.writeText('TP5-ASYNC').then(function () { window.__async = 'ok' }, function (e) { window.__async = 'blocked:' + e.name });
         else window.__async = 'absent';
       });
     </script>`,
  )
  const f = await openPage(p, REAL, id)
  // 本体の画面で、決まった字をクリップボードへ（本体の欄で選んで写す）。
  const paste = async () =>
    p.evaluate(() => {
      const t = document.createElement('textarea')
      t.id = 'tp5-paste'
      document.body.append(t)
      t.focus()
    })
  await p.evaluate(() => {
    const t = document.createElement('textarea')
    t.id = 'tp5-copy'
    t.value = 'HOST-TEXT'
    document.body.append(t)
    t.focus()
    t.select()
  })
  await p.keyboard.press('ControlOrMeta+C')
  const readBack = async () => {
    await p.evaluate(() => document.getElementById('tp5-paste')?.remove())
    await paste()
    await p.keyboard.press('ControlOrMeta+V')
    return p.locator('#tp5-paste').inputValue()
  }
  // (a) 読み込みの時の写し（人の操作の前）は通らない: 本体が写した字がそのまま貼れる。
  const atLoad = await readBack()
  const loadState = await f.evaluate(() => {
    const w = window as unknown as { __noclick?: string; __uaAtLoad?: string }
    return { noclick: w.__noclick, userActivationAtLoad: w.__uaAtLoad }
  })
  note('4.4-13 at load', { browserName, ...loadState, atLoad })
  expect(loadState.noclick).toBe('false')
  expect(atLoad).toBe('HOST-TEXT')
  // (b) 本体で Playwright がキーを押した数秒後に、枠がクリックなしで写す（__later）: 通る（両ブラウザー。報告の N1）。
  // 自動操作の下での観察で、原因は確かめていない（「キーを押さずに待つと通らない」の対照と、人の手での確かめが残り）。
  await expect
    .poll(() => f.evaluate(() => (window as unknown as { __later?: string }).__later ?? null), { timeout: 10_000 })
    .not.toBeNull()
  const afterHostKeys = await readBack()
  note('4.4-13 no-click after host keys', {
    later: await f.evaluate(() => (window as unknown as { __later?: string }).__later),
    afterHostKeys,
  })
  expect(afterHostKeys).toBe('TP5-LATER')
  const beforeClick = atLoad
  await f.locator('#b').click()
  await sleep(500)
  const inFrame = await f.evaluate(() => {
    const w = window as unknown as { __noclick?: string; __exec?: string; __async?: string }
    return { noclick: w.__noclick, exec: w.__exec, async: w.__async }
  })
  const afterClick = await readBack()
  note('4.4-13', { browserName, inFrame, beforeClick, afterClick })
  // 止まらない: クリックの後、枠の字に替わる（どちらのやり方で通ったかは、ブラウザーで違う。TP-0）。
  expect(afterClick).toMatch(/^TP5-(EXEC|ASYNC)$/)
  await ume.context.close()
})

// ---------- 成功の条件 ----------

interface McpAnswer {
  status: number
  isError: boolean
  data: Record<string, unknown> | null
  text: string
}

async function mcp(base: string, bearer: string, name: string, args: Record<string, unknown>): Promise<McpAnswer> {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }),
  })
  const raw = await res.text()
  const line = res.headers.get('Content-Type')?.includes('text/event-stream')
    ? (raw
        .split('\n')
        .find((l) => l.startsWith('data:'))
        ?.slice(5) ?? 'null')
    : raw
  let body: { result?: { content?: { text: string }[]; isError?: boolean } } | null = null
  try {
    body = JSON.parse(line)
  } catch {}
  const text = body?.result?.content?.[0]?.text ?? raw
  const m = /\n<data id="([0-9a-f]{16})">\n([\s\S]*)\n<\/data id="\1">$/.exec(text)
  let data: Record<string, unknown> | null = null
  try {
    data = JSON.parse(m ? (m[2] as string) : text)
  } catch {}
  return { status: res.status, isError: body?.result?.isError === true, data, text }
}

/** 鍵を作る（範囲は読む・書く）。元の値は、この実行の中だけに置く。終わったら取り消す。 */
async function makeKey(p: Page): Promise<{ id: string; secret: string }> {
  const list = await api<{ limits: { durations: number[] } }>(p, 'GET', '/api/api-keys')
  const res = await api<{ id: string; secret: string }>(p, 'POST', '/api/api-keys', {
    name: `TP-5 の通し ${Date.now()}`,
    expiresInDays: list.json.limits.durations[0],
    scopes: ['artifacts:read', 'artifacts:write'],
  })
  expect(res.status, JSON.stringify(res.json).slice(0, 200)).toBe(201)
  return res.json
}

test('成功の条件 (1): エージェントが MCP で4つの形のページを作り、人が開いたまま、書き換えが2秒以内に絵に出る', async ({
  browser,
}) => {
  test.setTimeout(240_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const key = await makeKey(p)
  const samples: { format: string; source: string; before: string; after: string; locate: string }[] = [
    { format: 'html', source: '<h1 id="m">はじめ</h1>', before: 'はじめ', after: 'かきかえ', locate: '#m' },
    {
      format: 'react',
      source: 'export default function App() { return <h1 id="m">はじめ</h1> }',
      before: 'はじめ',
      after: 'かきかえ',
      locate: '#m',
    },
    {
      format: 'svg',
      source: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="40"><text id="m" y="20">はじめ</text></svg>',
      before: 'はじめ',
      after: 'かきかえ',
      locate: '#m',
    },
    {
      format: 'mermaid',
      source: 'flowchart LR\n  A[はじめ] --> B[おわり]',
      before: 'はじめ',
      after: 'かきかえ',
      locate: '#diagram',
    },
  ]
  const times: Record<string, number> = {}
  try {
    for (const s of samples) {
      const created = await mcp(REAL, key.secret, 'page_create', {
        title: `MCP の ${s.format}`,
        format: s.format,
        source: s.source,
        idempotency_key: `tp5-${s.format}-${Date.now()}`,
      })
      expect(created.isError, created.text.slice(0, 300)).toBe(false)
      const id = String(created.data?.id ?? '')
      expect(id).not.toBe('')
      await p.goto(`${REAL}/p/${id}`)
      await expect(p.frameLocator(FRAME).locator(s.locate)).toContainText(s.before, { timeout: 30_000 })
      const read = await mcp(REAL, key.secret, 'page_read', { id })
      const version = Number(read.data?.version ?? 0)
      const t0 = Date.now()
      const edited = await mcp(REAL, key.secret, 'page_edit', {
        id,
        base_version: version,
        ops: [{ op: 'replace', find: s.before, replace: s.after }],
      })
      expect(edited.isError, edited.text.slice(0, 300)).toBe(false)
      await expect(p.frameLocator(FRAME).locator(s.locate)).toContainText(s.after, { timeout: 15_000 })
      times[s.format] = Date.now() - t0
    }
  } finally {
    await api(p, 'DELETE', `/api/api-keys/${key.id}`)
  }
  note('success-1 ms from MCP answer to drawn', times)
  for (const [format, ms] of Object.entries(times)) expect(ms, format).toBeLessThanOrEqual(2_000)
  await ume.context.close()
})

test('成功の条件 (3): 公開共有中のページへのエージェントの書き換えは、持ち主の承認の後にだけ出る', async ({
  browser,
}) => {
  test.setTimeout(180_000)
  const ume = await signIn(browser, UME, WIDE)
  const p = ume.page
  const key = await makeKey(p)
  try {
    const id = await createPage(p, '<h1 id="m">公開のまえ</h1>')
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
    await openPage(p, REAL, id, '#m')
    const read = await mcp(REAL, key.secret, 'page_read', { id })
    const edited = await mcp(REAL, key.secret, 'page_edit', {
      id,
      base_version: Number(read.data?.version ?? 0),
      ops: [{ op: 'replace', find: '公開のまえ', replace: '承認のあと' }],
    })
    expect(edited.isError, edited.text.slice(0, 300)).toBe(false)
    expect(edited.data?.status).toBe('approval_required')
    const approvalUrl = String(edited.data?.approvalUrl ?? '')
    expect(approvalUrl).toContain('/approvals/')
    // 承認の前: 持ち主の画面にも、公開リンクにも、部屋にも出ない。
    await sleep(2_500)
    await expect(p.frameLocator(FRAME).locator('#m')).toHaveText('公開のまえ')
    expect((await api<{ source: string }>(p, 'GET', `/api/pages/${id}`)).json.source).toBe('<h1 id="m">公開のまえ</h1>')
    const visitor = await browser.newContext({ locale: 'ja-JP', viewport: WIDE })
    const pub = await visitor.newPage()
    await pub.goto(link.url.replace(/^https?:\/\/[^/]+/, REAL))
    await expect(pub.frameLocator(FRAME).locator('#m')).toHaveText('公開のまえ', { timeout: 20_000 })
    // 持ち主が承認する（承認の画面。下見は文字の違い）。
    const ap = await ume.context.newPage()
    await ap.goto(approvalUrl.replace(/^https?:\/\/[^/]+/, REAL))
    await expect(ap.getByText('承認のあと').first()).toBeVisible({ timeout: 20_000 })
    await ap.getByRole('button', { name: '承認する' }).click()
    await expect(p.frameLocator(FRAME).locator('#m')).toHaveText('承認のあと', { timeout: 15_000 })
    expect((await api<{ source: string }>(p, 'GET', `/api/pages/${id}`)).json.source).toBe('<h1 id="m">承認のあと</h1>')
    // 公開リンクは「版」を見せる（版は、静かになってから 5 分で切る。room/snapshot.ts の SNAPSHOT_IDLE_MS）。承認の直後は、
    // まだ前の版のまま（作りのとおり。報告に書く）。ここでは、承認の前に出なかったことまでを見る。
    await pub.reload()
    note(
      'success-3 public link right after approval',
      await pub.frameLocator(FRAME).locator('#m').textContent({ timeout: 20_000 }),
    )
    await visitor.close()
  } finally {
    await api(p, 'DELETE', `/api/api-keys/${key.id}`)
  }
  await ume.context.close()
})
