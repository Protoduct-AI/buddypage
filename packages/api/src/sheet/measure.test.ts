// TS-2 の計測（SPEC v07 6.2 の3「配列の形の 5万セル（大きさ、構造、組み立ての時間）を測り、足りれば 5万に上げる」）。
// 数は手元の bun で測ったもの（本物の Durable Object では測っていない）。判定は大きさと構造の数だけ（時間は記録だけ。機械で違う）。
import { describe, expect, test } from 'bun:test'
import { addSheet, type CellWrite, setCells, setInput } from '@app/sheet'
import * as Y from 'yjs'
import { countStructs } from '../room/structs'
import { SHEET_LIMITS } from './check'
import { readSheetState } from './content'
import { sheetRules } from './rules'

const ms = (t0: number) => Math.round((performance.now() - t0) * 10) / 10

function measure(cells: number) {
  const cols = 20
  const rows = Math.ceil(cells / cols)
  const rules = sheetRules({ ...SHEET_LIMITS, cells, rows: Math.max(rows, SHEET_LIMITS.rows) })
  const a = new Y.Doc()
  const room = new Y.Doc()
  const send = (fn: () => void) => {
    const sv = Y.encodeStateVector(a)
    fn()
    const update = Y.encodeStateAsUpdate(a, sv)
    const t0 = performance.now()
    const v = rules.check({ update, decoded: Y.decodeUpdate(update), doc: room, source: 'person', actor: 'u' })
    const checkMs = ms(t0)
    if (v.verdict === 'reject') throw new Error(v.rule)
    const probe = new Y.Doc()
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(room))
    Y.applyUpdate(probe, update)
    const t1 = performance.now()
    const bad = v.probeCheck?.(probe)
    const probeMs = ms(t1)
    probe.destroy()
    if (bad) throw new Error(bad)
    Y.applyUpdate(room, update)
    const t2 = performance.now()
    rules.afterApply?.({ update, doc: room, source: 'person', rev: 1, seq: 1, held: [] })
    return { bytes: update.byteLength, checkMs, probeMs, afterMs: ms(t2) }
  }
  let sheet = ''
  send(() => (sheet = addSheet(a, 'S', rows, cols)))
  const writes: CellWrite[] = []
  for (let i = 0; i < cells; i++) {
    const row = Math.floor(i / cols)
    const col = i % cols
    writes.push({ row, col, cell: i % 10 === 0 ? { f: '=1+1', refs: [] } : { v: i } })
  }
  const whole = send(() => setCells(a, sheet, writes))
  const one = send(() => setInput(a, sheet, 3, 3, 'edited'))
  const t3 = performance.now()
  const state = readSheetState(room, () => null)
  const readMs = ms(t3)
  const stored = Y.encodeStateAsUpdate(room).byteLength
  const result = {
    cells,
    storedBytes: stored,
    structs: countStructs(room),
    fill: whole,
    oneEdit: one,
    readMs,
    readCells: state.book.sheets[0]!.cells.length,
  }
  a.destroy()
  room.destroy()
  return result
}

describe('measuring the array form at 20,000 and 50,000 cells', () => {
  test.each([20_000, 50_000])(
    '%d cells: size and structs are far below the room limits (5 MiB, 150,000)',
    (n) => {
      const r = measure(n)
      console.log(`TS-2 measure ${JSON.stringify(r)}`)
      expect(r.readCells).toBe(n)
      expect(r.storedBytes).toBeLessThan(5 * 1024 * 1024 * 0.5)
      expect(r.structs).toBeLessThan(150_000 * 0.1)
    },
    60_000,
  )
})
