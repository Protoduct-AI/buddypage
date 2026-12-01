// TS-3: シートの道具の依頼の形（request.ts）、式の足しの確かめ、承認の結びつけの単位の形、部屋の番号の見張り（足したシート）。
import { describe, expect, test } from 'bun:test'
import { addSheet, readBookView, setInput } from '@app/sheet'
import * as Y from 'yjs'
import { sameButQuotes } from '../../mcp/tools/sheet-core'
import { SheetRevWatch, sheetUnit } from '../content'
import { SHEET_UNIT_RE } from './plan'
import { endsWithOperator, parseCell, parseRange, readCreateSheets, readSheetOps } from './request'

describe('A1 positions', () => {
  test('cells and ranges, in any corner order; $ is allowed; bad text is refused', () => {
    expect(parseCell('B3')).toEqual({ row: 2, col: 1 })
    expect(parseCell('$AA$10')).toEqual({ row: 9, col: 26 })
    expect(parseRange('C4:A1')).toEqual({ top: 0, left: 0, bottom: 3, right: 2 })
    expect(parseRange('b2')).toEqual({ top: 1, left: 1, bottom: 1, right: 1 })
    for (const bad of ['', 'A0', '1A', 'A1:B2:C3', 'A', 'Sheet1!A1', 'R1C1', 'A1:', 'AAAA1'])
      expect([bad, parseRange(bad)]).toEqual([bad, null])
  })
})

describe('the shape of sheet_edit and sheet_create', () => {
  test('values must be a rectangle of text, numbers, booleans or null; the range must fit the values', () => {
    const ok = readSheetOps([
      {
        op: 'set_cells',
        range: 'B2:C3',
        values: [
          [1, 'a'],
          [true, null],
        ],
      },
    ])
    expect('ops' in ok && ok.ops[0]).toMatchObject({ op: 'set_cells', at: { row: 1, col: 1 } })
    const cases: [unknown, string][] = [
      [[{ op: 'set_cells', range: 'A1', values: [[1], [1, 2]] }], 'bad_values'],
      [[{ op: 'set_cells', range: 'A1', values: [[{ v: 1 }]] }], 'bad_values'],
      [[{ op: 'set_cells', range: 'A1', values: [[Number.NaN]] }], 'bad_values'],
      [[{ op: 'set_cells', range: 'A1:B1', values: [[1]] }], 'bad_values'],
      [[{ op: 'set_cells', range: 'GS1', values: [[1]] }], 'ref_out_of_range'],
      [[{ op: 'set_cells', range: 'A10000', values: [[1], [2]] }], 'ref_out_of_range'],
      [[{ op: 'set_cells', range: 'A1', values: [['x'.repeat(8_001)]] }], 'too_long'],
      [[{ op: 'set_format', range: 'A1', number_format: 'currency', seconds: true }], 'bad_format'],
      [[{ op: 'set_format', range: 'A1', number_format: 'percent', decimals: 7 }], 'bad_format'],
      [[{ op: 'insert_rows', at: 0 }], 'bad_range'],
      [[{ op: 'insert_columns', at: 'GZ' }], 'bad_range'],
      [[{ op: 'delete_rows', at: 1, count: 1001 }], 'bad_range'],
      [[{ op: 'add_sheet', name: 'a/b' }], 'bad_name'],
      [[{ op: 'rename_sheet', name: 'x' }], 'bad_op'],
      [[{ op: 'drop' }], 'bad_op'],
      [[{ op: 'set_cells', range: 'A1', values: [[1]], color: 'red' }], 'bad_op'],
      [[], 'too_many_ops'],
      [Array.from({ length: 101 }, () => ({ op: 'delete_sheet', sheet: 'x' })), 'too_many_ops'],
      [
        [
          {
            op: 'set_cells',
            range: 'A1',
            values: Array.from({ length: 101 }, () => Array.from({ length: 100 }, () => 1)),
          },
        ],
        'too_many_cells',
      ],
    ]
    for (const [ops, reason] of cases) {
      const r = readSheetOps(ops)
      expect([JSON.stringify(ops).slice(0, 80), 'problems' in r ? r.problems[0]?.reason : 'ok']).toEqual([
        JSON.stringify(ops).slice(0, 80),
        reason,
      ])
    }
  })

  test('create: no sheets makes one Sheet1; names must be unique and valid', () => {
    expect(readCreateSheets(undefined)).toEqual({ sheets: [{ name: 'Sheet1', values: [] }] })
    expect(readCreateSheets([{ values: [[1]] }, {}])).toEqual({
      sheets: [
        { name: 'Sheet1', values: [[1]] },
        { name: 'Sheet2', values: [] },
      ],
    })
    const dup = readCreateSheets([{ name: 'A' }, { name: 'a' }])
    expect('problems' in dup && dup.problems[0]?.reason).toBe('name_taken')
    const extra = readCreateSheets([{ name: 'A', rows: 5 }])
    expect('problems' in extra && extra.problems[0]?.reason).toBe('bad_op')
  })
})

describe('formula checks the tools add for agents', () => {
  test('a formula that ends with an operator is not complete; text inside quotes does not count', () => {
    for (const f of ['=1+', '=A1*', '=A1 &', '=1=', '=-', '=1<>', '=1+ '])
      expect([f, endsWithOperator(f)]).toEqual([f, true])
    for (const f of ['=1+2', '="a+"', '=A1%', '=SUM(A1:A2)', '="x"&"-"', '="unclosed+'])
      expect([f, endsWithOperator(f)]).toEqual([f, false])
  })

  test('IronCalc taking out quotes around a sheet name is not a change; anything else is', () => {
    expect(sameButQuotes('=Data!B4+1', "='Data'!B4+1")).toBe(true)
    expect(sameButQuotes("='My sheet'!A1", "='My sheet'!A1")).toBe(true)
    expect(sameButQuotes('=SUM(A1)', '=sum(a1)')).toBe(true)
    expect(sameButQuotes('=1+2', '=1++2')).toBe(false)
    expect(sameButQuotes('=A1', '=A1 B1')).toBe(false)
    expect(sameButQuotes('="abc"', '="ABC"')).toBe(false)
    expect(sameButQuotes('=upper("x")', '=UPPER("x")')).toBe(true)
  })

  test('the units an approval can be bound to have a fixed shape', () => {
    const s = 'sAbCdEfGh'
    for (const u of [
      sheetUnit.cell(s, 'r12345678:c12345678'),
      sheetUnit.format(s, 'r12345678:c12345678'),
      sheetUnit.axis(s, 'rows'),
      sheetUnit.axis(s, 'cols'),
      'sheets',
      'book',
    ])
      expect([u, SHEET_UNIT_RE.test(u)]).toEqual([u, true])
    for (const u of ['cell:x', 'rows:s1', 'sheets ', 'cell:sAbCdEfGh:r12345678:c12345678:extra'])
      expect([u, SHEET_UNIT_RE.test(u)]).toEqual([u, false])
  })
})

describe('the room’s per-unit numbers', () => {
  test('a sheet added together with its cells in one update gets numbers for every cell, row and column list', () => {
    const doc = new Y.Doc()
    const watch = new SheetRevWatch(doc)
    let sid = ''
    doc.transact(() => {
      sid = addSheet(doc, 'S', 3, 2)
      setInput(doc, sid, 0, 0, '1')
      setInput(doc, sid, 2, 1, '=A1*2')
    })
    watch.stop()
    const view = readBookView(doc).byId.get(sid)!
    const key = (r: number, c: number) => `${view.rows.live[r]}:${view.cols.live[c]}`
    expect([...watch.changed.keys()].sort()).toEqual(
      [
        'sheets',
        sheetUnit.axis(sid, 'rows'),
        sheetUnit.axis(sid, 'cols'),
        sheetUnit.cell(sid, key(0, 0)),
        sheetUnit.cell(sid, key(2, 1)),
      ].sort(),
    )
    // 次の更新（前からあるシート）では、変えたセルだけ。
    const next = new SheetRevWatch(doc)
    setInput(doc, sid, 1, 1, 'x')
    next.stop()
    expect([...next.changed.keys()]).toEqual([sheetUnit.cell(sid, key(1, 1))])
  })
})
