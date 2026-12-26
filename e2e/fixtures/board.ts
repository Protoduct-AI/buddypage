// ボードのブラウザーのテスト（board-draw・board-sync。T3a-5）の道具。本物の Worker（本物の部屋・D1。2つ目のサーバー 8798。
// 作り物の Access のログインだけを前に置いた配置）で動かす。部屋の中身は、画面の WebSocket のやりとりから組み立て直して読む
// （packages/web/src/board/room-watch.ts。本番の束にテストの口を足さない）。
import { type Browser, type BrowserContext, expect, type Page } from '@playwright/test'
import { type BoardWatch, watchBoard } from '../../packages/web/src/board/room-watch'
import { addRoomDelay, type Delay } from './delay'

// 手で回すときだけ、別に立てたサーバーを BOARD_E2E_BASE で指せる（既定は playwright.config.ts の2つ目のサーバー。
// E2E_PORT_SHIFT で番号をずらしたときは、同じだけずらす）。
import { REAL } from './ports'

export { REAL }
const HOST = new URL(REAL).host

export interface Who {
  email: string
  name: string
}
export const UME: Who = { email: 'ume@local.invalid', name: 'うめ' }
export const HARUKA: Who = { email: 'haruka@local.invalid', name: 'はるか' }
export const MIO: Who = { email: 'mio@local.invalid', name: 'みお' }

export interface Side {
  context: BrowserContext
  page: Page
  /** ページのエラー・コンソールのエラー・CSP の違反。 */
  problems: string[]
  /** 自分の所以外への通信。 */
  external: string[]
  /** 今の接続の、画面の文書（つなぎ直すと、新しい接続の分に替わる）。 */
  room(): BoardWatch
  /** 接続の数（つなぎ直すたびに増える）。 */
  connections(): number
  /** 全部の接続で、読めずに飛ばした枠の数（テストの終わりに 0 を見る）。 */
  skipped(): number
}

export async function signIn(
  browser: Browser,
  who: Who,
  viewport = { width: 1280, height: 860 },
  opts: { delay?: Delay; touch?: boolean } = {},
): Promise<Side> {
  // touch: 指で触る画面（スマホ）に見立てる（Chromium だけ。isMobile は Firefox に無い）。
  const context = await browser.newContext({
    locale: 'ja-JP',
    viewport,
    ...(opts.touch ? { hasTouch: true, isMobile: true } : {}),
  })
  // 遅れを足す中継（T3a-5b）。部屋の通だけ。
  if (opts.delay) await addRoomDelay(context, opts.delay)
  const page = await context.newPage()
  const problems: string[] = []
  const external: string[] = []
  page.on('pageerror', (err) => problems.push(String(err)))
  page.on('console', (msg) => {
    if (msg.type() !== 'error' || /status of (403|404|409)\b/.test(msg.text())) return
    // Firefox: ページを移る途中で、読みかけの書体が止められた（NS_BINDING_ABORTED）。移ったテストの側の都合で、画面の不具合ではない。
    if (/downloadable font: download failed .* status=2152398850 /.test(msg.text())) return
    problems.push(msg.text())
  })
  page.on('request', (req) => {
    const url = new URL(req.url())
    if ((url.protocol === 'http:' || url.protocol === 'https:' || url.protocol.startsWith('ws')) && url.host !== HOST)
      external.push(req.url())
  })
  let current = watchBoard()
  let count = 0
  const watches = [current]
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/room')) return
    count++
    const watch = watchBoard()
    current = watch
    watches.push(watch)
    ws.on('framesent', (f) => watch.frame('out', typeof f.payload === 'string' ? f.payload : new Uint8Array(f.payload)))
    ws.on('framereceived', (f) =>
      watch.frame('in', typeof f.payload === 'string' ? f.payload : new Uint8Array(f.payload)),
    )
  })
  await page.goto(`${REAL}/__local/login?as=${encodeURIComponent(who.email)}&name=${encodeURIComponent(who.name)}&to=/`)
  await expect(page.getByRole('heading', { level: 1, name: '一覧' })).toBeVisible()
  return {
    context,
    page,
    problems,
    external,
    room: () => current,
    connections: () => count,
    skipped: () => watches.reduce((n, w) => n + w.skipped, 0),
  }
}

/** API を、画面と同じ出どころから呼ぶ（Origin が要る経路のため）。 */
export async function api<T = unknown>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p as string, {
        method: m as string,
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: b === undefined ? undefined : JSON.stringify(b),
      })
      return { status: res.status, json: (await res.json().catch(() => null)) as T }
    },
    [method, path, body] as const,
  )
}

export async function createBoard(page: Page, title = 'ボードの試し'): Promise<string> {
  const res = await api<{ id: string }>(page, 'POST', '/api/artifacts', { kind: 'board', title })
  expect(res.status).toBe(201)
  return res.json.id
}

/** オーナーが、ほかの人に役割を付ける（その人は一度ログインしてあること）。 */
export async function share(page: Page, id: string, who: Who, role: 'viewer' | 'commenter' | 'editor') {
  const info = await api<{ metaRev: number }>(page, 'GET', `/api/artifacts/${id}`)
  const res = await api(page, 'POST', `/api/artifacts/${id}/shares`, {
    metaRev: info.json.metaRev,
    subject: { type: 'user', email: who.email },
    role,
  })
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300)
}

export const boardRegion = (page: Page) => page.getByRole('region', { name: 'ホワイトボード' })

/** ボードを開いて、描く部品が出て、部屋とそろうまで待つ。 */
export async function openBoard(side: Side, id: string) {
  await side.page.goto(`${REAL}/b/${id}`)
  await waitCanvas(side.page)
}

export async function waitCanvas(page: Page) {
  await expect(page.locator('.board-canvas[data-board-ready] canvas.excalidraw__canvas.interactive')).toBeVisible({
    timeout: 20_000,
  })
  // 部屋とそろう（読み込み中が消える）。
  await expect(page.getByText('ボードを用意しています…')).toHaveCount(0)
}

/** 空いている所を押して、描く部品にフォーカスを渡す（キーの道具を使う前に）。 */
export async function focusCanvas(page: Page, at = { x: 1200, y: 780 }) {
  await page.keyboard.press('Escape')
  await page.mouse.click(at.x, at.y)
}

/** 道具のキーで四角を描く（左上 from から右下 to へ）。 */
export async function drawRect(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await focusCanvas(page)
  await page.keyboard.press('r')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Escape')
}

/** 付箋（四角と中の文字）。四角を描き、Enter で中の文字を打つ。 */
export async function drawNote(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, text: string) {
  await focusCanvas(page)
  await page.keyboard.press('r')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Enter')
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
}

/** つかんで動かす（steps 回に分けて、各回 stepMs 待つ）。 */
export async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  opts: { steps?: number; stepMs?: number } = {},
) {
  const steps = opts.steps ?? 10
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)
    if (opts.stepMs) await page.waitForTimeout(opts.stepMs)
  }
  await page.mouse.up()
}

/** 描く部品の絵（下の canvas）の、その点のまわりに、濃い色が描かれているか。 */
export async function inkAt(page: Page, at: { x: number; y: number }, radius = 3): Promise<boolean> {
  return page.evaluate(
    ([x, y, r]) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.excalidraw__canvas.static')
      if (!canvas) return false
      const box = canvas.getBoundingClientRect()
      const scale = canvas.width / box.width
      const ctx = canvas.getContext('2d')
      if (!ctx) return false
      const px = ctx.getImageData(
        Math.round((x - box.left - r) * scale),
        Math.round((y - box.top - r) * scale),
        Math.round(2 * r * scale) + 1,
        Math.round(2 * r * scale) + 1,
      ).data
      for (let i = 0; i < px.length; i += 4) {
        const dark = px[i]! + px[i + 1]! + px[i + 2]! < 200 && px[i + 3]! > 200
        if (dark) return true
      }
      return false
    },
    [at.x, at.y, radius] as const,
  )
}

/**
 * 要素の左の辺の真ん中に、線が描かれているか（場面の座標から画面の点へ。ボードを開いてから場面を動かしていないこと。
 * 方眼に吸い付くので、押した点ではなく、要素の本当の位置で見る）。
 */
export async function inkOnElement(page: Page, el: { x: number; y: number; height: number }): Promise<boolean> {
  const box = await page.locator('canvas.excalidraw__canvas.static').boundingBox()
  if (!box) return false
  return inkAt(page, { x: box.x + el.x, y: box.y + el.y + el.height / 2 })
}

/** 描く部品の絵（下の canvas）の、濃い点の数（場面を動かした後でも「何か描かれているか」を見る）。 */
export async function inkCount(page: Page, scope = ''): Promise<number> {
  return page.evaluate((sel) => {
    const c = document.querySelector<HTMLCanvasElement>(`${sel} canvas.excalidraw__canvas.static`.trim())
    const d = c?.getContext('2d')?.getImageData(0, 0, c.width, c.height).data
    if (!d) return 0
    let dark = 0
    for (let i = 0; i < d.length; i += 4) if (d[i]! + d[i + 1]! + d[i + 2]! < 200 && d[i + 3]! > 200) dark++
    return dark
  }, scope)
}

/** 要素の位置と文字だけ（2人の比べ用）。 */
export const shape = (els: { id: string; type: string; x: number; y: number; text?: unknown }[]) =>
  els.map((e) => ({ id: e.id, type: e.type, x: Math.round(e.x), y: Math.round(e.y), text: e.text ?? null }))
