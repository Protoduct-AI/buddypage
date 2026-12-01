import { describe, expect, test } from 'bun:test'
import { readA1Book, setInput, setCrashMarks, crashMarkKey, insertAxis, readBookView } from '@app/sheet'
import { LiveSheetModel } from '@app/sheet/engine'
import { SheetMirror } from '../mirror'
import { FakeWorker, settle, sheetDoc } from '../testing'
import { CalcClient } from './client'
import type { CalcRequest } from './protocol'

const VIEW = { sheet: 0, r1: 0, r2: 19, c1: 0, c2: 5 }

function fakeTimers() {
  let now = 1_700_000_000_000
  const fns = new Map<number, { fn: () => void; ms: number; next: number }>()
  let id = 0
  return {
    now: () => now,
    timers: {
      setInterval(fn: () => void, ms: number) {
        fns.set(++id, { fn, ms, next: now + ms })
        return id
      },
      clearInterval(i: unknown) {
        fns.delete(i as number)
      },
    },
    advance(ms: number) {
      const end = now + ms
      while (now < end) {
        now = Math.min(end, now + 50)
        for (const t of [...fns.values()])
          if (t.next <= now) {
            t.next = now + t.ms
            t.fn()
          }
      }
    },
  }
}

type WorkerOpts = ConstructorParameters<typeof FakeWorker>[0]

function setup(inputs: Record<string, string>, workerFor: (i: number) => WorkerOpts = () => ({})) {
  const { doc, sheetId } = sheetDoc(20, 6, inputs)
  const mirror = new SheetMirror(doc)
  const workers: FakeWorker[] = []
  const clock = fakeTimers()
  const found: string[][] = []
  const client = new CalcClient({
    mirror,
    createWorker: () => {
      const w = new FakeWorker(workerFor(workers.length))
      workers.push(w)
      return w
    },
    busyMs: 5_000,
    abortMs: 30_000,
    now: clock.now,
    timers: clock.timers,
    onFound: (cells) => found.push(cells.map((c) => c.input)),
  })
  client.setView(VIEW)
  return { doc, sheetId, mirror, client, workers, clock, found }
}

describe('calc client: values flow from Yjs to the view', () => {
  test('a typed value reaches the view through the fast path (patch), and a row insert rebuilds', async () => {
    const { doc, sheetId, client, workers } = setup({ A1: '2', A2: '=A1*10' })
    await settle()
    expect(client.valueAt(0, 1, 0)?.text).toBe('20')
    setInput(doc, sheetId, 0, 0, '7')
    await settle()
    expect(client.valueAt(0, 1, 0)?.text).toBe('70')
    const kinds = workers[0].sent.map((m) => m.type)
    expect(kinds.at(-1)).toBe('patch')
    insertAxis(doc, sheetId, 'rows', 0, 1)
    await settle()
    expect(workers[0].sent.at(-1)?.type).toBe('build')
    expect(client.valueAt(0, 2, 0)?.text).toBe('70')
    expect(client.status.kind).toBe('ready')
  })

  test('the patched model and a fresh build give the same values after many random writes', async () => {
    const { doc, sheetId, client } = setup({ A1: '1' })
    await settle()
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) >>> 0
      return seed % n
    }
    for (let i = 0; i < 200; i++) {
      const r = rnd(20)
      const c = rnd(6)
      const kind = rnd(4)
      const text =
        kind === 0 ? String(rnd(1000)) : kind === 1 ? `=A${rnd(20) + 1}+B${rnd(20) + 1}` : kind === 2 ? '' : `t${i}`
      setInput(doc, sheetId, r, c, text)
      if (i % 17 === 0) await settle()
    }
    await settle()
    const fresh = LiveSheetModel.build(readA1Book(doc), Date.now())
    for (let r = 0; r < 20; r++)
      for (let c = 0; c < 6; c++) expect(client.valueAt(0, r, c)?.text).toBe(fresh.formatted(0, r, c))
    fresh.free()
  })
})

const HEAVY = '=SUM(B1:B3)*99'
const hasAnyFormula = (req: CalcRequest) =>
  req.type === 'build' && req.book.sheets.some((s) => s.cells.some((c) => c.input.startsWith('=')))
const hasHeavy = (req: CalcRequest) =>
  req.type === 'build' && req.book.sheets.some((s) => s.cells.some((c) => c.input === HEAVY))

describe('calc client: stopping heavy formulas (SPEC v07 6.2, 6.8)', () => {
  test('busy after 5 s, stopped at 30 s, the stopping cell is found, and the rest is calculated', async () => {
    // 0 番の Worker は、重い式で答えない（固まる）。切り分けの Worker は、重い式を含む組み立てで止まる。
    const { client, workers, clock, found, mirror } = setup({ A1: '1', A2: '=A1+1', A3: HEAVY, A4: '=A2*2' }, (i) =>
      i === 0 ? { never: true } : { crashOn: hasHeavy },
    )
    await settle()
    expect(client.status.kind).toBe('loading')
    clock.advance(5_100)
    expect(client.status.kind).toBe('busy')
    clock.advance(25_000)
    for (let i = 0; i < 40 && client.status.kind !== 'ready'; i++) {
      await settle()
      clock.advance(200)
    }
    expect(workers[0].terminated).toBe(true)
    expect(found).toEqual([[HEAVY]])
    expect(client.status.kind).toBe('ready')
    // 外した式は文字として見え、ほかは計算される。
    expect(client.valueAt(0, 2, 0)?.text).toBe(HEAVY)
    expect(client.valueAt(0, 3, 0)?.text).toBe('4')
    expect(mirror.excludedCount()).toBe(1)
    expect(client.gaveUp).toBeNull()
  })

  test('one slow try (a single time-out) never puts a room mark on a good formula; it is only set aside on this screen', async () => {
    // 0 番（本体）と 1 番（切り分けの最初の試し）だけが答えない。ほかは正しく計算する（レビュー 1往復めの中1）。
    const { client, clock, found, mirror } = setup({ A1: '2', A2: '=A1*10' }, (i) => (i <= 1 ? { never: true } : {}))
    await settle()
    for (let i = 0; i < 80 && client.status.kind !== 'ready'; i++) {
      clock.advance(1_000)
      await settle()
    }
    expect(client.status.kind).toBe('ready')
    expect(found).toEqual([])
    // 見つけた扱いになった式は、この画面だけで外す（部屋には書かない）。
    expect(mirror.markedIds()).toEqual([])
  })

  test('the stop button stops at once; stopping again during the search drops all formulas, and restart recalculates', async () => {
    const { client, workers, clock, mirror } = setup({ A1: '1', A2: '=A1+1', A3: HEAVY }, (i) =>
      i === 0 ? { never: true } : { never: true },
    )
    await settle()
    clock.advance(5_100)
    expect(client.status.kind).toBe('busy')
    client.stop()
    await settle()
    expect(workers[0].terminated).toBe(true)
    expect(client.status.kind).toBe('isolating')
    client.stop()
    await settle()
    expect(client.status.kind).toBe('stopped')
    expect(mirror.excludeAll).toBe(true)
    // 止めた後の Worker も答えない作り物なので、ここで答えるものに替える。
    const last = workers.at(-1)!
    expect(last.sent.at(-1)?.type).toBe('build')
    const book = (last.sent.at(-1) as Extract<CalcRequest, { type: 'build' }>).book
    expect(book.sheets[0].cells.every((c) => !c.input.startsWith('='))).toBe(true)
  })

  test('when the search gives up, all formulas are dropped and the count is reported', async () => {
    const always = () => true
    const { client, clock, mirror } = setup({ A1: '=1+1', A2: '=2+2' }, (i) =>
      i === 0 ? { never: true } : { crashOn: always },
    )
    await settle()
    clock.advance(30_100)
    for (let i = 0; i < 60 && client.status.kind !== 'ready'; i++) {
      await settle()
      clock.advance(200)
    }
    // 作り物は式が無くても止まるので、式を全部外した後も止まる → 計算をやめる（くり返さない）。
    for (let i = 0; i < 20 && client.status.kind !== 'failed'; i++) {
      await settle()
      clock.advance(200)
    }
    expect(client.gaveUp).toEqual({ count: 2 })
    expect(mirror.excludeAll).toBe(true)
    expect(client.status.kind).toBe('failed')
  })

  test('when the search gives up but the sheet works without formulas, values show and formulas stay as text', async () => {
    const { client, clock, mirror } = setup({ A1: '=1+1', A2: '=2+2', A3: '9' }, (i) =>
      i === 0 ? { never: true } : { crashOn: hasAnyFormula },
    )
    await settle()
    clock.advance(30_100)
    for (let i = 0; i < 60 && client.status.kind !== 'ready'; i++) {
      await settle()
      clock.advance(200)
    }
    expect(client.status.kind).toBe('ready')
    expect(mirror.excludedCount()).toBeGreaterThan(0)
    expect(client.valueAt(0, 2, 0)?.text).toBe('9')
  })

  test('a cell marked in the room is never sent as a formula (S22)', async () => {
    const { doc, sheetId, client, workers } = setup({ A1: '5', A2: HEAVY })
    await settle()
    const view = readBookView(doc)
    const sv = view.byId.get(sheetId)!
    const key = crashMarkKey(sheetId, sv.rows.live[1], sv.cols.live[0])
    const cell = readA1Book(doc).sheets[0].cells.find((c) => c.row === 1)!
    setCrashMarks(doc, [[key, { mark: cell.mark!, by: 'person', user: 'u1', at: 1 }]])
    await settle()
    const last = workers[0].sent.at(-1) as Extract<CalcRequest, { type: 'build' }>
    expect(last.type).toBe('build')
    expect(last.book.sheets[0].cells.find((c) => c.row === 1)?.input).toBe(`'${HEAVY}`)
    expect(client.valueAt(0, 1, 0)?.text).toBe(HEAVY)
  })
})

describe('calc client: time functions (S7)', () => {
  test('a sheet with NOW() is recalculated when the minute changes; a sheet without it is not', async () => {
    const withTime = setup({ A1: '=MINUTE(NOW())' })
    const without = setup({ A1: '=1+1' })
    await settle()
    for (const s of [withTime, without]) {
      s.clock.advance(61_000)
      await settle()
    }
    expect(withTime.workers[0].sent.some((m) => m.type === 'tick')).toBe(true)
    expect(without.workers[0].sent.some((m) => m.type === 'tick')).toBe(false)
  })
})
