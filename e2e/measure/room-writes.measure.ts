// 部屋の書き込みの測り（SPEC_room_writes_v02 の 2章、成功の条件 1・2）。TY-0 の測り（枝 ty-0）を、TY-1 で本体の測りとして
// 入れ直した。手元の wrangler dev（packages/api/test/workerd/fixtures/wrangler.room-writes.jsonc）だけを相手にする。
// 部屋の SQL の文ごとの `rowsWritten` を、テスト用の Worker（room-writes-worker.mjs）の中だけで足す。本体のコードに測りは無い。
// 同じ回の中で、W = 0（今までの1通ずつ）と W = 500（TY-1 の既定）を、部屋の調整値を替えて測り、比べる。
//
// 回し方: `bun run measure:room-writes`（playwright.room-writes.config.ts がサーバーを立てる）。結果は ROOM_WRITES_OUT
// （既定 /tmp/room-writes-results.json）に書く。Chromium だけ（日本語入力は CDP の作り物の変換）。
import { writeFileSync } from 'node:fs'
import { type Browser, type CDPSession, type Page, expect, test } from '@playwright/test'
import {
  api,
  drag,
  drawRect,
  focusCanvas,
  HARUKA,
  REAL,
  type Side,
  share,
  signIn,
  UME,
  waitCanvas,
} from '../fixtures/board'

const OUT = process.env.ROOM_WRITES_OUT ?? '/tmp/room-writes-results.json'
const W = Number(process.env.ROOM_WRITES_W ?? 500)
const results: Record<string, unknown> = {}

test.describe.configure({ mode: 'serial' })
test.setTimeout(600_000)
test.afterAll(() => writeFileSync(OUT, JSON.stringify(results, null, 2)))

interface Frames {
  update: number[]
  awareness: number
}
function watchFrames(page: Page): Frames {
  const f: Frames = { update: [], awareness: 0 }
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/room')) return
    ws.on('framesent', (frame) => {
      const p = frame.payload
      if (typeof p === 'string') return
      if (p[0] === 0 && p[1] === 2) f.update.push(Date.now())
      else if (p[0] === 1) f.awareness++
    })
  })
  return f
}

const rows = async (id: string) =>
  ((await (await fetch(`${REAL}/__meter/rows/${id}`)).json()) as { total: number }).total
const reset = (id: string) => fetch(`${REAL}/__meter/reset/${id}`, { method: 'POST' })
async function setWindow(id: string, ms: number) {
  const res = await fetch(`${REAL}/__meter/window/${id}?ms=${ms}`, { method: 'POST' })
  expect(res.ok).toBe(true)
}

/** 測る: 落ち着くのを待ち、数を 0 にし、操作し、届き終わるのを待って、行と通を読む。 */
async function measure(page: Page, frames: Frames, id: string, op: () => Promise<void>) {
  await page.waitForTimeout(1500)
  await reset(id)
  const updates = frames.update.length
  const awareness = frames.awareness
  await op()
  await page.waitForTimeout(2500)
  return {
    rows: await rows(id),
    updates: frames.update.length - updates,
    awareness: frames.awareness - awareness,
  }
}

const EN = 'The quick brown fox jumps over the lazy dog. '
const en = (n: number) => EN.repeat(Math.ceil(n / EN.length)).slice(0, n)

async function newArtifact(page: Page, path: string, body: object) {
  const r = await api<{ id: string }>(page, 'POST', path, body)
  expect(r.status, JSON.stringify(r.json)).toBe(201)
  return r.json.id
}
async function openDoc(page: Page, id: string) {
  await page.goto(`${REAL}/d/${id}`)
  const body = page.getByRole('textbox', { name: '本文' })
  await expect(body).toBeEditable({ timeout: 30_000 })
  await body.click()
  await page.waitForTimeout(300)
}

type Scenario = (side: Side, w: number) => Promise<{ rows: number; updates: number; awareness: number }>

const scenarios: Record<string, { limit: number; run: Scenario }> = {
  // 成功の条件 1: 文書の英字 300 字で 35% 以下。
  docEn300: {
    limit: 0.35,
    run: async (side, w) => {
      const frames = watchFrames(side.page)
      const id = await newArtifact(side.page, '/api/artifacts', { kind: 'doc', title: `測り 英字 W=${w}` })
      await setWindow(id, w)
      await openDoc(side.page, id)
      return measure(side.page, frames, id, () => side.page.keyboard.type(en(300), { delay: 120 }))
    },
  },
  // 日本語入力 100 字で 25% 以下。
  docJa100: {
    limit: 0.25,
    run: async (side, w) => {
      const frames = watchFrames(side.page)
      const id = await newArtifact(side.page, '/api/artifacts', { kind: 'doc', title: `測り 日本語 W=${w}` })
      await setWindow(id, w)
      await openDoc(side.page, id)
      const cdp: CDPSession = await side.context.newCDPSession(side.page)
      const phrases: [string, string][] = [
        ['きょうは', '今日は'],
        ['よいてんき', '良い天気'],
        ['ですね。', 'ですね。'],
        ['あしたは', '明日は'],
        ['あめが', '雨が'],
        ['ふるそうです', '降るそうです'],
        ['。かいぎの', '。会議の'],
        ['しりょうを', '資料を'],
        ['じゅんびして', '準備して'],
        ['おきます。', 'おきます。'],
      ]
      return measure(side.page, frames, id, async () => {
        let committed = 0
        outer: for (;;) {
          for (const [reading, out] of phrases) {
            for (let k = 1; k <= reading.length; k++) {
              const t = `${reading.slice(0, k - 1)}k`
              await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length })
              const r = reading.slice(0, k)
              await cdp.send('Input.imeSetComposition', { text: r, selectionStart: r.length, selectionEnd: r.length })
              await side.page.waitForTimeout(90)
            }
            await cdp.send('Input.imeSetComposition', {
              text: out,
              selectionStart: out.length,
              selectionEnd: out.length,
            })
            await side.page.waitForTimeout(200)
            await cdp.send('Input.insertText', { text: out })
            committed += out.length
            await side.page.waitForTimeout(150)
            if (committed >= 100) break outer
          }
        }
      })
    },
  },
  // スライド 100 字で 35% 以下。
  slides100: {
    limit: 0.35,
    run: async (side, w) => {
      const frames = watchFrames(side.page)
      const id = await newArtifact(side.page, '/api/slides', {
        title: `測り スライド W=${w}`,
        slides: [{ layout: 'content', slots: { title: 'x', body: 'y' } }],
      })
      await setWindow(id, w)
      await side.page.goto(`${REAL}/l/${id}`)
      const field = side.page.getByRole('textbox', { name: '1 枚めの題' })
      await expect(field).toBeVisible({ timeout: 20_000 })
      await field.click()
      await side.page.keyboard.press('End')
      return measure(side.page, frames, id, () => side.page.keyboard.type(en(100), { delay: 120 }))
    },
  },
  // ボードのドラッグ 5 秒で 60% 以下。
  boardDrag5s: {
    limit: 0.6,
    run: async (side, w) => {
      const frames = watchFrames(side.page)
      const id = await newArtifact(side.page, '/api/artifacts', { kind: 'board', title: `測り ボード W=${w}` })
      await setWindow(id, w)
      await side.page.goto(`${REAL}/b/${id}`)
      await waitCanvas(side.page)
      await drawRect(side.page, { x: 300, y: 250 }, { x: 480, y: 370 })
      await side.page.waitForTimeout(800)
      await focusCanvas(side.page)
      await side.page.keyboard.press('v')
      return measure(side.page, frames, id, () =>
        drag(side.page, { x: 308, y: 310 }, { x: 700, y: 560 }, { steps: 150, stepMs: 33 }),
      )
    },
  },
}

for (const [name, s] of Object.entries(scenarios)) {
  test(`${name}: rows at W=${W} against W=0 stay within ${Math.round(s.limit * 100)}%`, async ({ browser }) => {
    const base = await signIn(browser, UME)
    const before = await s.run(base, 0)
    await base.context.close()
    const batched = await signIn(browser, UME)
    const after = await s.run(batched, W)
    await batched.context.close()
    const share = after.rows / before.rows
    results[name] = { w0: before, [`w${W}`]: after, share: Math.round(share * 1000) / 1000 }
    console.log(name, JSON.stringify(results[name]))
    expect(before.rows).toBeGreaterThan(0)
    expect(share).toBeLessThanOrEqual(s.limit)
  })
}

// 成功の条件 2: 2つの画面で英字 150 字。相手に出るまでの遅れの p95 が、W = 0 より W＋200 ms 以内の増え。字は全部そろう。
async function latency(browser: Browser, w: number) {
  const ume = await signIn(browser, UME)
  const haruka = await signIn(browser, HARUKA)
  const id = await newArtifact(ume.page, '/api/artifacts', { kind: 'doc', title: `測り 遅れ W=${w}` })
  await setWindow(id, w)
  await share(ume.page, id, HARUKA, 'editor')
  await openDoc(ume.page, id)
  await haruka.page.goto(`${REAL}/d/${id}`)
  await expect(haruka.page.getByRole('textbox', { name: '本文' })).toBeEditable({ timeout: 30_000 })
  await ume.page.evaluate(() => {
    const g = window as unknown as { __typed: number[] }
    g.__typed = []
    document.addEventListener('keydown', () => g.__typed.push(Date.now()), { capture: true })
  })
  await haruka.page.evaluate(() => {
    const g = window as unknown as { __seen: number[] }
    g.__seen = []
    const pm = document.querySelector('.ProseMirror') as HTMLElement
    const base = (pm.textContent ?? '').length
    new MutationObserver(() => {
      let flag = 0
      for (const el of pm.querySelectorAll('.doc-caret')) flag += (el.textContent ?? '').length
      const real = (pm.textContent ?? '').length - base - flag
      const now = Date.now()
      while (g.__seen.length < real) g.__seen.push(now)
    }).observe(pm, { subtree: true, childList: true, characterData: true })
  })
  const n = 150
  await ume.page.waitForTimeout(1000)
  await ume.page.keyboard.type(en(n), { delay: 120 })
  await ume.page.waitForTimeout(2000)
  const typed = await ume.page.evaluate(() => (window as unknown as { __typed: number[] }).__typed)
  const seen = await haruka.page.evaluate(() => (window as unknown as { __seen: number[] }).__seen)
  const lat: number[] = []
  for (let i = 0; i < Math.min(typed.length, seen.length); i++) lat.push((seen[i] as number) - (typed[i] as number))
  lat.sort((a, b) => a - b)
  const pct = (p: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] as number
  const peerText = (await haruka.page.getByRole('textbox', { name: '本文' }).textContent()) ?? ''
  await ume.context.close()
  await haruka.context.close()
  return { n: lat.length, p50: pct(0.5), p95: pct(0.95), max: lat.at(-1), peerHasAll: peerText.includes(en(n).trim()) }
}

test(`two screens, 150 chars: the p95 delay at W=${W} grows by at most W + 200 ms over W=0, and nothing is lost`, async ({
  browser,
}) => {
  const before = await latency(browser, 0)
  const after = await latency(browser, W)
  results.latency = { w0: before, [`w${W}`]: after, growthP95: after.p95 - before.p95 }
  console.log('latency', JSON.stringify(results.latency))
  expect(before.peerHasAll).toBe(true)
  expect(after.peerHasAll).toBe(true)
  expect(after.p95 - before.p95).toBeLessThanOrEqual(W + 200)
})

// TY-2（SPEC_room_writes_v02 9.1）: シートでいちばん速い入力の、10 秒の窓の中の本文の更新の通の数（いちばん多い窓）。シートの
// 部屋は W = 0 なので、段は 300。150 を越える操作があれば、数を見直す（報告に書く）。シートには「フィル」（つまんで引く埋め）は
// 無いので、続けて貼る・貼って下へ、を測る。
function busiestWindow(times: number[], ms = 10_000): number {
  let best = 0
  let from = 0
  for (let i = 0; i < times.length; i++) {
    while ((times[i] as number) - (times[from] as number) >= ms) from++
    best = Math.max(best, i - from + 1)
  }
  return best
}

test('TY-2: the fastest sheet input per 10 s (Enter, held paste, paste down)', async ({ browser }) => {
  const side = await signIn(browser, UME)
  const frames = watchFrames(side.page)
  const id = await newArtifact(side.page, '/api/sheets', {
    title: '測り シートの速い入力',
    sheets: [{ values: [['12', '34']] }],
  })
  await side.page.goto(`${REAL}/t/${id}`)
  const grid = side.page.getByTestId('sheet-grid')
  await expect(grid).toBeVisible({ timeout: 30_000 })
  await grid.locator('[data-cell="A1"]').click()
  await expect(side.page.getByTestId('sheet-input')).toBeFocused()
  /** 列（0 から）の1行めへ、キーボードで移る（打った後は表が下へ動き、上のセルが描かれていないので、押さない）。 */
  const pick = async (a1: string) => {
    await side.page.keyboard.press('ControlOrMeta+Home')
    for (let i = 0; i < a1.charCodeAt(0) - 65; i++) await side.page.keyboard.press('ArrowRight')
    await expect(side.page.getByTestId('sheet-input')).toBeFocused()
  }
  const run = async (name: string, op: (until: number) => Promise<void>) => {
    await side.page.waitForTimeout(1500)
    const start = frames.update.length
    await op(Date.now() + 10_000)
    await side.page.waitForTimeout(1500)
    const sent = frames.update.slice(start)
    const out = { updates: sent.length, busiest10s: busiestWindow(sent) }
    results[`sheet-${name}`] = out
    console.log(`sheet-${name}`, JSON.stringify(out))
    return out
  }
  const k = side.page.keyboard
  // 1. 速い人の打ち方（1字 60 ms。数字1字と Enter を続ける）。
  await pick('C1')
  await run('enter-fast-human', async (until) => {
    while (Date.now() < until) await k.type('7\n', { delay: 60 })
  })
  // 2. 機械の速さ（待ちなし）。人には出せない上の限り。
  await pick('D1')
  await run('enter-machine', async (until) => {
    while (Date.now() < until) await k.type('7\n')
  })
  // 3. 貼り付けのキーを押したまま（キーのくり返し 33 ms。同じセルに同じ値）。
  await pick('A1')
  await k.press('ControlOrMeta+c')
  await pick('F1')
  await run('paste-held', async (until) => {
    while (Date.now() < until) {
      await k.press('ControlOrMeta+v')
      await side.page.waitForTimeout(33)
    }
  })
  // 4. 貼って下へ（貼り付けと ↓ を、くり返しの速さで交互に）。
  await pick('H1')
  await run('paste-down', async (until) => {
    while (Date.now() < until) {
      await k.press('ControlOrMeta+v')
      await side.page.waitForTimeout(33)
      await k.press('ArrowDown')
      await side.page.waitForTimeout(33)
    }
  })
  await side.context.close()
})

// TY-2: 本物の画面と部屋で、上限を越えても手元を失わない（上限を 3 に下げる。今の画面は rate で断られ、待って送り直す）。
test('TY-2: a real screen over a lowered limit is refused with rate, keeps typing, and the room ends with every character', async ({
  browser,
}) => {
  const ume = await signIn(browser, UME)
  const id = await newArtifact(ume.page, '/api/artifacts', { kind: 'doc', title: '測り 回数の上限' })
  const set = await fetch(`${REAL}/__meter/rate/${id}?batched=3&single=3`, { method: 'POST' })
  expect(set.ok).toBe(true)
  const rated: number[] = []
  let closed = 0
  ume.page.on('websocket', (ws) => {
    if (!ws.url().includes('/room')) return
    ws.on('framereceived', (frame) => {
      if (typeof frame.payload === 'string' && frame.payload.includes('"reason":"rate"')) rated.push(Date.now())
    })
    ws.on('close', () => closed++)
  })
  await openDoc(ume.page, id)
  const text = en(80)
  await ume.page.keyboard.type(text, { delay: 60 })
  // The room's window is 10 s: wait until everything is in.
  const reader = await signIn(browser, UME)
  await expect
    .poll(
      async () => {
        await reader.page.goto(`${REAL}/d/${id}`)
        const body = reader.page.getByRole('textbox', { name: '本文' })
        await expect(body).toBeEditable({ timeout: 30_000 })
        return (await body.textContent()) ?? ''
      },
      { timeout: 60_000, intervals: [3_000] },
    )
    .toContain(text.trim())
  results.rateReal = { refusals: rated.length, closed }
  console.log('rate-real', JSON.stringify(results.rateReal))
  expect(rated.length).toBeGreaterThan(0)
  expect(closed).toBe(0) // refused, not cut off
  await expect(ume.page.getByRole('textbox', { name: '本文' })).toContainText(text.trim())
  await ume.context.close()
  await reader.context.close()
})
