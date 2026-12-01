// 計算の Worker（TS-2b）を、本物の workerd（`wrangler dev --local`）で、本体の代わりの Worker から束ね CALC で呼んで確かめる。
// 2つの Worker を1つの `wrangler dev` で束ねる（`-c 呼ぶ側 -c 計算の Worker`。手元の開発の手順と同じ形）。
// 5万セルの時間もここで測る（呼ぶ側から見た往復。何もしない往復を引く）。数は記録に出す（報告に使う）。
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { CALC_WORKER_CPU_MS, MAX_CELLS } from '@app/sheet'
import { TestBook } from '../../../sheet/test/helpers'
import type { EvaluateResponse, WireBook, WireCell } from '../../src/wire'

const PKG = join(import.meta.dir, '..', '..')
const ROOT = join(PKG, '..', '..')
const WRANGLER = join(ROOT, 'node_modules', '.bin', 'wrangler')
const NOW = Date.UTC(2026, 10, 28, 1, 2, 3)
const CRASH1 = '=SUM((A1:A10000*TRANSPOSE(A1:A10000))*(A1:A10000*TRANSPOSE(A1:A10000)))'
const CRASH2 = '=SUM(A1:A10000*TRANSPOSE(A1:A10000)*A1:A10000*TRANSPOSE(A1:A10000))'
/** 手元だけの待ち（本物の配置は CPU 5 秒・メモリー 128 MB で止まるので、既定の 試し 24 回・20 秒・1回 10 秒で足りる見込み。TS-7）。 */
const LOCAL_WAIT = { budgetMs: 500_000, callTimeoutMs: 120_000 }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

interface Dev {
  base: string
  pid: number
  stop(): Promise<void>
  logs(): string
}

async function startDev(
  configs: string[],
  cwd: string,
  health: string,
  vars: Record<string, string> = {},
): Promise<Dev> {
  const port = await freePort()
  const inspector = await freePort()
  const state = mkdtempSync('/tmp/calc-workerd-')
  const base = `http://127.0.0.1:${port}`
  const proc = Bun.spawn(
    [
      WRANGLER,
      'dev',
      '--local',
      ...configs.flatMap((c) => ['-c', c]),
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      String(inspector),
      '--persist-to',
      state,
      '--show-interactive-dev-session=false',
      '--log-level',
      'warn',
      ...Object.entries({ PUBLIC_ORIGIN: base, ...vars }).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
    ],
    {
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
    },
  )
  let log = ''
  const drain = async (s: ReadableStream<Uint8Array>) => {
    const d = new TextDecoder()
    for await (const c of s) log += d.decode(c, { stream: true })
  }
  void drain(proc.stdout)
  void drain(proc.stderr)
  const stop = async () => {
    proc.kill()
    await proc.exited
    rmSync(state, { recursive: true, force: true })
  }
  const start = Date.now()
  for (;;) {
    if (proc.exitCode !== null) throw new Error(`wrangler dev exited (${proc.exitCode}):\n${log}`)
    try {
      const res = await fetch(`${base}${health}`)
      if (res.status < 500 || res.status === 503) break
    } catch {}
    if (Date.now() - start > 90_000) {
      await stop()
      throw new Error(`wrangler dev did not answer:\n${log}`)
    }
    await sleep(200)
  }
  return { base, pid: proc.pid, stop, logs: () => log }
}

/** wrangler の子孫のプロセスの RSS の合計（バイト。workerd を含む）。 */
function treeRss(root: number): number {
  const out = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=,rss=']).stdout.toString()
  const rows = out
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
  const kids = new Map<number, number[]>()
  for (const [pid, ppid] of rows) kids.set(ppid, [...(kids.get(ppid) ?? []), pid])
  const rss = new Map(rows.map(([pid, , r]) => [pid, r * 1024]))
  let total = 0
  const stack = [root]
  while (stack.length) {
    const p = stack.pop()!
    total += rss.get(p) ?? 0
    stack.push(...(kids.get(p) ?? []))
  }
  return total
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)]
const MiB = (n: number) => Math.round(n / 2 ** 20)

let dev: Dev
beforeAll(async () => {
  dev = await startDev([join('test', 'workerd', 'fixtures', 'caller.jsonc'), 'wrangler.jsonc'], PKG, '/health')
}, 120_000)
afterAll(async () => {
  await dev?.stop()
})

const raw = async (op: 'evaluate' | 'check', body: unknown) => {
  const t = performance.now()
  const res = await fetch(`${dev.base}/raw/${op}`, { method: 'POST', body: JSON.stringify(body) })
  const text = await res.text()
  return { ms: performance.now() - t, body: JSON.parse(text) as EvaluateResponse }
}
const book = (cells: WireCell[], rows: number, cols: number): WireBook => ({
  timezone: 'Asia/Tokyo',
  sheets: [{ name: 'S', rows, cols, cells }],
})
const req = (b: WireBook, ranges: unknown[] = []) => ({ v: 1, book: b, nowMs: NOW, ranges })

/** 5万セル（500 行 × 100 列。半分が値、半分が、左の値と上の式を指す式。式の鎖は 500 段）。 */
function fiftyK(): WireBook {
  const col = (c: number) => {
    let s = ''
    for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
    return s
  }
  const cells: WireCell[] = []
  for (let r = 0; r < 500; r++)
    for (let c = 0; c < 100; c++)
      cells.push(
        c % 2 === 0
          ? [r, c, String((r * 31 + c * 7) % 1000)]
          : [r, c, `=${col(c - 1)}${r + 1}*2+${r > 0 ? `${col(c)}${r}` : '0'}`],
      )
  return book(cells, 500, 100)
}

describe('外からの道と口', () => {
  test('計算の Worker の fetch は、束ねからでも 404（読む口は RPC の2つだけ）', async () => {
    expect(await (await fetch(`${dev.base}/calc-fetch`, { method: 'POST' })).text()).toBe('404')
  })

  test('範囲の値と、式の検査が、束ねの RPC で返る', async () => {
    const r = await raw(
      'evaluate',
      req(
        book(
          [
            [0, 0, '1200'],
            [1, 0, '=A1*2', '"¥"#,##0'],
          ],
          2,
          1,
        ),
        [{ sheet: 0, row: 0, col: 0, rows: 2, cols: 1 }],
      ),
    )
    expect(r.body).toMatchObject({ ok: true, ranges: [{ values: ['1200', '¥2,400'], kinds: [1, 1] }] })
    const c = await raw('check', {
      v: 1,
      sheets: [{ name: 'S', rows: 5, cols: 5 }],
      formulas: [{ sheet: 0, row: 1, col: 1, input: '=A1 B1' }],
    })
    expect(c.body).toMatchObject({ ok: true, results: [{ ok: false, problems: [{ code: 'changed' }] }] })
  })
})

describe('要求ごとに新しい Instance', () => {
  test(
    '止まる式（外積）で止まった後、次の依頼が通る',
    async () => {
      const cells: WireCell[] = Array.from({ length: 10_000 }, (_, r) => [r, 0, String(r + 1)] as WireCell)
      cells.push([0, 1, CRASH1])
      const crashed = await raw('evaluate', req(book(cells, 10_000, 2)))
      console.log(`[TS-2b] crash call: ${Math.round(crashed.ms)} ms, answer ${JSON.stringify(crashed.body)}`)
      expect(crashed.body).toEqual({ ok: false, reason: 'engine_crash' })
      const next = await raw(
        'evaluate',
        req(
          book(
            [
              [0, 0, '5'],
              [0, 1, '=A1+1'],
            ],
            1,
            2,
          ),
          [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 2 }],
        ),
      )
      expect(next.body).toMatchObject({ ok: true, ranges: [{ values: ['5', '6'] }] })
    },
    { timeout: 120_000 },
  )

  test(
    '重い式（=SUM(SEQUENCE(1000000))）の後に、5万セルを続けて 20 回読んでも落ちず、記憶が積み上がらない',
    async () => {
      const heavy = await raw(
        'evaluate',
        req(book([[0, 0, '=SUM(SEQUENCE(1000000))']], 1, 1), [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 1 }]),
      )
      expect(heavy.body).toMatchObject({ ok: true, ranges: [{ values: ['5E+11'] }] })
      const big = req(fiftyK(), [{ sheet: 0, row: 0, col: 0, rows: 500, cols: 100 }])
      const rss: number[] = []
      for (let i = 0; i < 20; i++) {
        const r = await raw('evaluate', big)
        expect(r.body.ok).toBe(true)
        rss.push(treeRss(dev.pid))
      }
      console.log(`[TS-2b] RSS after each of 20 reads (MiB): ${rss.map(MiB).join(' ')}`)
      const firstHalf = Math.max(...rss.slice(0, 10))
      const lastHalf = Math.max(...rss.slice(10))
      expect(lastHalf - firstHalf).toBeLessThan(256 * 2 ** 20)
    },
    { timeout: 300_000 },
  )

  test(
    'シートいっぱいの範囲（1万行×200 列）を配列として返す式: 落ちないか、落ちても次の依頼が通る',
    async () => {
      const r = await raw(
        'evaluate',
        req(book([[0, 0, '=SEQUENCE(10000,200)']], 10_000, 200), [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 1 }]),
      )
      console.log(`[TS-2b] full-sheet array: ${Math.round(r.ms)} ms, ${JSON.stringify(r.body).slice(0, 120)}`)
      expect(r.body.ok || (r.body as { reason: string }).reason === 'engine_crash').toBe(true)
      const next = await raw(
        'evaluate',
        req(book([[0, 0, '=2*3']], 1, 1), [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 1 }]),
      )
      expect(next.body).toMatchObject({ ok: true, ranges: [{ values: ['6'] }] })
    },
    { timeout: 120_000 },
  )
})

describe('本体の切り分け（S24）を、本物の止まり方で', () => {
  test(
    '外積の2つの式を含むブック: 止まる2つだけに印の候補が付き、ほかのセルの値が返る',
    async () => {
      const tb = new TestBook(31)
      const sid = tb.addSheet('S', 10_000, 3)
      for (let r = 0; r < 50; r++) tb.setCell(sid, tb.idAt(sid, r, 0), { v: r + 1 })
      // 手元の workerd では、止まる式1回が約 20 秒かかる（128 MB で止めず、wasm の 4 GiB まで使ってから止まる）。試しを減らす
      // ために、ふつうの式は2つにする（TS-1 のテストの2つの止まる式は、そのまま）。
      const inputs = ['=SUM(A1:A50)', CRASH1, '=A2*10', CRASH2]
      inputs.forEach((f, r) => {
        tb.setInput(sid, r, 1, f)
      })
      const a1 = tb.a1()
      const t = performance.now()
      const res = await fetch(`${dev.base}/sheet`, {
        method: 'POST',
        body: JSON.stringify({
          book: a1,
          ranges: [{ sheet: 0, row: 0, col: 1, rows: 4, cols: 1 }],
          nowMs: NOW,
          ...LOCAL_WAIT,
        }),
      })
      const r = (await res.json()) as {
        status: string
        newMarks: { cell: string; mark: string }[]
        ranges: { values: string[] }[]
        tries: number
      }
      console.log(`[TS-2b] isolation: ${Math.round(performance.now() - t)} ms, ${r.tries} tries, status ${r.status}`)
      expect(r.status).toBe('ok')
      const bad = a1.sheets[0].cells.filter((c) => c.input === CRASH1 || c.input === CRASH2)
      expect(r.newMarks.map((m) => m.cell).sort()).toEqual(bad.map((c) => c.id!).sort())
      expect(r.ranges[0].values).toEqual(['1275', CRASH1, '20', CRASH2])
      // 印が当たれば、次は1回。
      const again = (await (
        await fetch(`${dev.base}/sheet`, {
          method: 'POST',
          body: JSON.stringify({
            book: a1,
            ranges: [{ sheet: 0, row: 0, col: 1, rows: 4, cols: 1 }],
            nowMs: NOW,
            ...LOCAL_WAIT,
            marks: r.newMarks.map((m) => [m.cell, m.mark]),
          }),
        })
      ).json()) as { status: string; tries: number }
      expect(again).toMatchObject({ status: 'ok', tries: 1 })
    },
    { timeout: 600_000 },
  )
})

describe('5万セルの時間（v07 6.2 の条件）', () => {
  test(
    '組み立て＋計算（範囲なし）と、全部のセルを読む（500×100）。CPU の上限（5,000 ms）に入る',
    async () => {
      const noops: number[] = []
      for (let i = 0; i < 10; i++) noops.push((await raw('evaluate', req(book([[0, 0, '1']], 1, 1)))).ms)
      const noop = median(noops)
      const b = fiftyK()
      expect(b.sheets[0].cells.length).toBe(MAX_CELLS)
      const plain: number[] = []
      const read: number[] = []
      for (let i = 0; i < 7; i++) {
        plain.push((await raw('evaluate', req(b))).ms - noop)
        const r = await raw('evaluate', req(b, [{ sheet: 0, row: 0, col: 0, rows: 500, cols: 100 }]))
        expect(r.body.ok).toBe(true)
        read.push(r.ms - noop)
      }
      // 値だけ（式なし）の5万セルと、重めの式（各行の SUMPRODUCT・VLOOKUP）を混ぜた5万セル。
      const values = book(
        b.sheets[0].cells.map(([r, c]) => [r, c, String(r * c)] as WireCell),
        500,
        100,
      )
      const mixed = book(
        b.sheets[0].cells.map(([r, c, input]) =>
          c === 99
            ? ([r, c, `=SUMPRODUCT(A${r + 1}:CU${r + 1},A1:CU1)+VLOOKUP(${r % 500},A1:B500,2,FALSE)`] as WireCell)
            : ([r, c, input] as WireCell),
        ),
        500,
        100,
      )
      const valuesMs: number[] = []
      const mixedMs: number[] = []
      for (let i = 0; i < 5; i++) {
        valuesMs.push(
          (await raw('evaluate', req(values, [{ sheet: 0, row: 0, col: 0, rows: 500, cols: 100 }]))).ms - noop,
        )
        const m = await raw('evaluate', req(mixed, [{ sheet: 0, row: 0, col: 0, rows: 500, cols: 100 }]))
        expect(m.body.ok).toBe(true)
        mixedMs.push(m.ms - noop)
      }
      const fmt = (xs: number[]) => `median ${Math.round(median(xs))} ms, max ${Math.round(Math.max(...xs))} ms`
      console.log(`[TS-2b] noop ${noop.toFixed(1)} ms`)
      console.log(`[TS-2b] 50k (25k values + 25k chained formulas), build+evaluate, no range: ${fmt(plain)}`)
      console.log(`[TS-2b] 50k same, + read all 50k cells: ${fmt(read)}`)
      console.log(`[TS-2b] 50k values only, + read all: ${fmt(valuesMs)}`)
      console.log(`[TS-2b] 50k with 500 SUMPRODUCT+VLOOKUP rows, + read all: ${fmt(mixedMs)}`)
      for (const xs of [plain, read, valuesMs, mixedMs]) expect(median(xs)).toBeLessThan(CALC_WORKER_CPU_MS)
    },
    { timeout: 300_000 },
  )
})

describe('手元の開発の形（本体と計算の Worker を1つの wrangler dev で）', () => {
  test(
    '`bun run dev:api` と同じ設定の組で立ち上がり、本体が答える',
    async () => {
      const pair = await startDev(
        ['wrangler.jsonc', '../calc/wrangler.jsonc'],
        join(ROOT, 'packages', 'api'),
        '/api/health',
      )
      try {
        const res = await fetch(`${pair.base}/api/health`)
        expect([200, 503]).toContain(res.status)
        expect(pair.logs()).not.toMatch(/CALC[^\n]*not connected/i)
      } finally {
        await pair.stop()
      }
    },
    { timeout: 180_000 },
  )
})
