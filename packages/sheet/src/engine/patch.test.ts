// TS-4 の速い道（`LiveSheetModel.patch`）: 書き換えたセルだけを当てた結果が、作り直した結果と同じ。
import { describe, expect, test } from 'bun:test'
import type { A1Book, A1Cell } from '../a1book'
import { LiveSheetModel } from './index'
import { initEngineFromNode } from './node'

initEngineFromNode()

const NOW = Date.UTC(2026, 10, 28, 3, 0, 0)

function book(cells: A1Cell[]): A1Book {
  return { timezone: 'Asia/Tokyo', sheets: [{ name: 'S', rows: 30, cols: 6, cells }] }
}

describe('patch (the fast path)', () => {
  test('random single-cell writes give the same values as a fresh build', () => {
    let seed = 11
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return seed % n
    }
    const state = new Map<string, A1Cell>()
    const live = LiveSheetModel.build(book([]), NOW)
    for (let i = 0; i < 400; i++) {
      const row = rnd(30)
      const col = rnd(6)
      const k = rnd(5)
      const input =
        k === 0
          ? ''
          : k === 1
            ? String(rnd(100))
            : k === 2
              ? `=A${rnd(30) + 1}+B${rnd(30) + 1}`
              : k === 3
                ? `'t${i}`
                : '=SUM(A1:C10)'
      const cell =
        input === ''
          ? null
          : {
              row,
              col,
              input,
              ...(k === 1 && i % 3 === 0 ? { numFmt: { kind: 'percent' as const, decimals: 1 } } : {}),
            }
      if (cell) state.set(`${row}:${col}`, cell)
      else state.delete(`${row}:${col}`)
      expect(live.patch([{ sheet: 0, row, col, cell }], NOW)).toBe(true)
    }
    const cells = [...state.values()].sort((a, b) => a.row - b.row || a.col - b.col)
    const fresh = LiveSheetModel.build(book(cells), NOW)
    for (let r = 0; r < 30; r++)
      for (let c = 0; c < 6; c++) expect(live.formatted(0, r, c)).toBe(fresh.formatted(0, r, c))
    // その後の update（全部を読み比べる）も、何も当て直さない。
    expect(live.update(book(cells), NOW).result.set).toBe(0)
    fresh.free()
    live.free()
  })

  test('a cell outside the sheet or an unknown sheet is refused (the caller rebuilds)', () => {
    const live = LiveSheetModel.build(book([]), NOW)
    expect(live.patch([{ sheet: 0, row: 30, col: 0, cell: { row: 30, col: 0, input: '1' } }], NOW)).toBe(false)
    expect(live.patch([{ sheet: 1, row: 0, col: 0, cell: null }], NOW)).toBe(false)
    expect(live.patch([{ sheet: 0, row: 0, col: 0, cell: { row: 1, col: 0, input: '1' } }], NOW)).toBe(false)
    live.free()
  })
})
