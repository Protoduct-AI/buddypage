// IronCalc を止める式の切り分け（S16 の守りの3つめ。レビュー 1往復めの追記: 外積で 1万×1万の配列を作る式）。
// 止める式のセルだけを「計算できない」にして、ほかのセルの計算を続けられること。
import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { type A1Book, cellPos, crashMark, excludeCells, findCrashingCells, knownCrashPositions } from '../src/a1book'
import { LiveSheetModel } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { TestBook } from './helpers'

beforeAll(() => initEngineFromNode())

function fakeBook(n: number): A1Book {
  return {
    timezone: 'UTC',
    sheets: [
      { name: 'S', rows: n, cols: 1, cells: Array.from({ length: n }, (_, r) => ({ row: r, col: 0, input: `=${r}` })) },
    ],
  }
}
/** 渡されたブックで、IronCalc に渡る式の位置（文字に落としていないもの）。 */
const live = (b: A1Book) =>
  new Set(b.sheets[0].cells.filter((c) => c.input.startsWith('=')).map((c) => cellPos(0, c.row, c.col)))

describe('切り分けの手順（IronCalc の代わりに、止まる条件を決めて試す）', () => {
  test('止める式が無ければ、1回で終わる', async () => {
    const r = await findCrashingCells(fakeBook(100), async () => true)
    expect(r).toEqual({ excluded: [], gaveUp: false, tries: 1 })
  })

  test('1つのセルが止める: そのセルだけを外す（試す回数は log2 ほど）', async () => {
    const bad = cellPos(0, 637, 0)
    const r = await findCrashingCells(fakeBook(1000), async (b) => !live(b).has(bad))
    expect(r.excluded).toEqual([bad])
    expect(r.gaveUp).toBe(false)
    expect(r.tries).toBeLessThanOrEqual(14)
  })

  test('いくつかのセルが、それぞれ止める', async () => {
    const bad = [3, 400, 999].map((r) => cellPos(0, r, 0))
    const r = await findCrashingCells(fakeBook(1000), async (b) => !bad.some((p) => live(b).has(p)))
    expect([...r.excluded].sort()).toEqual([...bad].sort())
  })

  test('2つが揃うと止まる: どちらか1つを外せば足りる', async () => {
    const [x, y] = [cellPos(0, 10, 0), cellPos(0, 20, 0)]
    const r = await findCrashingCells(fakeBook(50), async (b) => !(live(b).has(x) && live(b).has(y)))
    expect(r.excluded).toHaveLength(1)
    expect([x, y]).toContain(r.excluded[0])
  })

  test('式を全部外しても止まるなら、あきらめて式を全部外す', async () => {
    const r = await findCrashingCells(fakeBook(10), async () => false)
    expect(r.gaveUp).toBe(true)
    expect(r.excluded).toHaveLength(10)
  })

  test('外す数の上限を越えたら、あきらめる', async () => {
    const r = await findCrashingCells(fakeBook(40), async (b) => live(b).size === 0, { maxCells: 5 })
    expect(r.gaveUp).toBe(true)
  })

  test('部屋の印（known）が当たれば、1回で終わる。当たらない印は、ふつうに探す', async () => {
    const bad = cellPos(0, 637, 0)
    const judge = async (b: A1Book) => !live(b).has(bad)
    expect(await findCrashingCells(fakeBook(1000), judge, { known: [bad] })).toEqual({
      excluded: [bad],
      gaveUp: false,
      tries: 1,
    })
    const r = await findCrashingCells(fakeBook(1000), judge, { known: [cellPos(0, 5, 0), cellPos(0, 99999, 0)] })
    expect(r.excluded.sort()).toEqual([bad, cellPos(0, 5, 0)].sort())
  })

  test('試す回数の上限（maxTries）を越えたら、あきらめて式を全部外す', async () => {
    const r = await findCrashingCells(fakeBook(20_000), async (b) => live(b).size < 10, { maxTries: 30 })
    expect(r.gaveUp).toBe(true)
    expect(r.tries).toBe(30)
    expect(r.excluded).toHaveLength(20_000)
  })

  test('指紋（crashMark）: 式が同じなら同じ、変われば違う。印は今の式に当たるセルだけ', () => {
    const b = new TestBook(41)
    const sid = b.addSheet('S', 3, 3)
    b.setInput(sid, 0, 0, '=1+1')
    b.setInput(sid, 1, 0, '=2+2')
    const book = b.a1()
    const [c0, c1] = book.sheets[0].cells
    expect(c0.mark).toBe(crashMark({ f: '=1+1', refs: [] }))
    expect(c0.mark).not.toBe(c1.mark)
    expect(
      knownCrashPositions(
        book,
        new Map([
          [c0.id!, c0.mark!],
          [c1.id!, 'deadbeef'],
        ]),
      ),
    ).toEqual([cellPos(0, 0, 0)])
    b.setInput(sid, 0, 0, '=1+2') // 式が変わると、前の印は当たらない
    expect(knownCrashPositions(b.a1(), new Map([[c0.id!, c0.mark!]]))).toEqual([])
  })

  test('外したセルは、式の文字を文字の値として出し、理由を付ける', () => {
    const b = excludeCells(fakeBook(3), new Set([cellPos(0, 1, 0)]))
    expect(b.sheets[0].cells[1]).toEqual({ row: 1, col: 0, input: "'=1", blocked: ['engine_crash'] })
    expect(b.sheets[0].cells[0].input).toBe('=0')
  })
})

describe('本物の IronCalc で（試すたびに新しいプロセス）', () => {
  const tryInChild = async (b: A1Book) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures', 'try-build.ts')], {
      stdin: new Blob([JSON.stringify(b)]),
      stdout: 'ignore',
      stderr: 'ignore',
    })
    const code = await p.exited
    if (code !== 0 && code !== 3) throw new Error(`try-build exited ${code}`)
    return code === 0
  }

  test(
    'レビューの2つの止まる式（外積で 1万×1万）: その2つのセルだけが計算できず、ほかのセルは計算される',
    async () => {
      const b = new TestBook(31)
      const sid = b.addSheet('S', 10_000, 3)
      for (let r = 0; r < 50; r++) b.setCell(sid, b.idAt(sid, r, 0), { v: r + 1 })
      const crash1 = '=SUM((A1:A10000*TRANSPOSE(A1:A10000))*(A1:A10000*TRANSPOSE(A1:A10000)))'
      const crash2 = '=SUM(A1:A10000*TRANSPOSE(A1:A10000)*A1:A10000*TRANSPOSE(A1:A10000))'
      const benign = ['=SUM(A1:A50)', '=A2*10', '=COUNT(A:A)', '=MAX(A1:A10000)']
      // 止まる式は、検査を通る（ふつうの参照だけ）。
      b.setInput(sid, 0, 1, benign[0])
      b.setInput(sid, 1, 1, crash1)
      b.setInput(sid, 2, 1, benign[1])
      b.setInput(sid, 3, 1, benign[2])
      b.setInput(sid, 4, 1, crash2)
      b.setInput(sid, 5, 1, benign[3])
      const book = b.a1()
      const found = await findCrashingCells(book, tryInChild)
      expect(found.gaveUp).toBe(false)
      expect([...found.excluded].sort()).toEqual([cellPos(0, 1, 1), cellPos(0, 4, 1)].sort())
      // 外した形は、この（止まっていない）実体で組み立てられ、ほかのセルが計算される。
      const m = LiveSheetModel.build(excludeCells(book, new Set(found.excluded)), 0)
      expect([0, 2, 3, 5].map((r) => m.formatted(0, r, 1))).toEqual(['1275', '20', '50', '50'])
      expect(m.formatted(0, 1, 1)).toBe(crash1) // 式は文字として見える（直せる）
      expect(m.formatted(0, 4, 1)).toBe(crash2)
      m.free()
      console.log(`[crash] 試した回数 ${found.tries}`)
    },
    { timeout: 180_000 },
  )
})
