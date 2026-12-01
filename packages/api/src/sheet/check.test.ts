// TS-2: シートの部屋の検査（SPEC v07 6章 TS-2 の行、6.8 の TS-2 の足し）。部屋の代わりに、部屋と同じ順（確かめる → 写しで試す →
// 当てる → 手当て）で更新を通す小さな土台で見る。部屋そのものの道は room-sheet.test.ts。
import { describe, expect, test } from 'bun:test'
import {
  addSheet,
  cellsKv,
  clearCrashMarks,
  crashMark,
  crashMarkKey,
  deleteAxis,
  deleteSheet,
  formatsKv,
  insertAxis,
  moveAxis,
  moveSheet,
  patchStyles,
  readA1Book,
  readColWidths,
  readStyles,
  setColumnWidths,
  setStyles,
  stylesKv,
  readBookView,
  readCrashMarks,
  renameSheet,
  setCrashMarks,
  setFormats,
  setInput,
  setTimezone,
  sheetsGone,
  sheetsMap,
} from '@app/sheet'
import { slowRead } from '@app/ykv'
import * as Y from 'yjs'
import type { HeldUpdate } from '../room/validate'
import { anyItem, craft, deletedItem } from '../test/board'
import { countLive, SHEET_LIMITS, SHEET_SERVER_CLIENT, type SheetLimits } from './check'
import { sheetRules } from './rules'

/** 部屋のまね。`commit` は、断ったら決まりの名前、通したら null。 */
function makeRoom(limits: Partial<SheetLimits> = {}) {
  const doc = new Y.Doc()
  const rules = sheetRules({ ...SHEET_LIMITS, ...limits })
  const held: HeldUpdate[] = []
  let seq = 0
  const clients: Y.Doc[] = []
  function commit(update: Uint8Array, source: 'person' | 'room' = 'person', actor = 'u-owner'): string | null {
    const decoded = Y.decodeUpdate(update)
    const v = rules.check({ update, decoded, doc, source, ...(source === 'person' ? { actor } : {}) })
    if (v.verdict === 'reject') return v.rule
    const probe = new Y.Doc()
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(doc))
    Y.applyUpdate(probe, update)
    const bad = v.probeCheck?.(probe) ?? null
    probe.destroy()
    if (bad) return bad
    seq++
    if (v.verdict === 'hold') held.push({ seq, rule: v.rule, rev: seq, by: source === 'person' ? actor : 'room' })
    Y.applyUpdate(doc, update)
    const res = rules.afterApply?.({ update, doc, source, rev: seq, seq, held: [...held] })
    for (const u of res?.updates ?? []) {
      const r = commit(u, 'room')
      if (r) throw new Error(`a room update was refused: ${r}`)
    }
    for (const s of res?.resolved ?? [])
      held.splice(
        held.findIndex((h) => h.seq === s),
        1,
      )
    return null
  }
  /** 画面の手元の文書（部屋の今の中身から）。 */
  function client(): Y.Doc {
    const c = new Y.Doc()
    Y.applyUpdate(c, Y.encodeStateAsUpdate(doc))
    clients.push(c)
    return c
  }
  /** 画面の書き込みを1つの更新にして、部屋に送る。 */
  function write(c: Y.Doc, fn: () => void, actor = 'u-owner'): string | null {
    const before = Y.encodeStateVector(c)
    c.transact(fn)
    return commit(Y.encodeStateAsUpdate(c, before), 'person', actor)
  }
  /**
   * 部屋の今の中身から作った新しい画面で1つ書く（断られた画面は、手元を捨てて読み直す。本物の画面と同じ。断られた項目を持った
   * ままの画面の次の更新は、部屋に無い番号を待って保留になる）。
   */
  function step(fn: (c: Y.Doc) => void, actor = 'u-owner'): string | null {
    const c = new Y.Doc()
    Y.applyUpdate(c, Y.encodeStateAsUpdate(doc))
    try {
      return write(c, () => fn(c), actor)
    } finally {
      c.destroy()
    }
  }
  /** 部屋の中身を、全員の手元に届ける。 */
  function sync(): void {
    for (const c of clients) {
      Y.applyUpdate(c, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(c)))
    }
  }
  return { doc, commit, client, write, step, sync, held }
}

/** シート1枚の部屋と、その画面。 */
function withSheet(limits: Partial<SheetLimits> = {}) {
  const room = makeRoom(limits)
  const a = room.client()
  let sheet = ''
  expect(room.write(a, () => (sheet = addSheet(a, 'Sheet1', 10, 5)))).toBeNull()
  const s = sheetsMap(a).get(sheet) as Y.Map<unknown>
  return { ...room, a, sheet, s }
}

const rowIds = (doc: Y.Doc, sheet: string) => readBookView(doc).byId.get(sheet)!.rows.live
const colIds = (doc: Y.Doc, sheet: string) => readBookView(doc).byId.get(sheet)!.cols.live

describe('what a person may write', () => {
  test('values, formulas, formats, rows, columns, names, deleting and bringing back: all pass; the room reads the same book', () => {
    const { a, sheet, write, doc, sync } = withSheet()
    expect(write(a, () => setInput(a, sheet, 0, 0, '¥1,000'))).toBeNull()
    expect(write(a, () => setInput(a, sheet, 1, 0, '=A1*2'))).toBeNull()
    expect(write(a, () => setInput(a, sheet, 2, 0, "=SUM(A1:A2)+'Sheet1'!A1"))).toBeNull()
    // 断る関数は、画面の側で書く前に断る（書かない）。
    expect(setInput(a, sheet, 3, 0, '=RAND()')).toMatchObject({ ok: false, error: { code: 'formula' } })
    expect(
      write(a, () => setFormats(a, sheet, [{ row: 0, col: 1, numFmt: { kind: 'percent', decimals: 1 } }])),
    ).toBeNull()
    expect(write(a, () => insertAxis(a, sheet, 'rows', 1, 2))).toBeNull()
    expect(write(a, () => insertAxis(a, sheet, 'cols', 0, 1))).toBeNull()
    expect(write(a, () => moveAxis(a, sheet, 'rows', 0, 1, 4))).toBeNull()
    expect(write(a, () => deleteAxis(a, sheet, 'cols', 3, 1))).toBeNull()
    expect(write(a, () => renameSheet(a, sheet, 'Money'))).toBeNull()
    expect(write(a, () => setTimezone(a, 'Europe/Paris'))).toBeNull()
    let second = ''
    expect(write(a, () => (second = addSheet(a, 'Other')))).toBeNull()
    expect(write(a, () => deleteSheet(a, second))).toBeNull()
    // 消したシートを戻す（消した印を消す）、消した行を戻す、セルを空にする: 正しい書き込み（6.8: キーを消させない、を外す）。
    expect(write(a, () => sheetsGone(a).delete(second))).toBeNull()
    const gone = (sheetsMap(a).get(sheet) as Y.Map<unknown>).get('colsGone') as Y.Map<true>
    const goneId = [...gone.keys()][0]!
    expect(write(a, () => gone.delete(goneId))).toBeNull()
    expect(write(a, () => setInput(a, sheet, 0, 0, ''))).toBeNull()
    sync()
    expect(readA1Book(doc)).toEqual(readA1Book(a))
    expect(readA1Book(doc).sheets.map((s) => s.name)).toEqual(['Money', 'Other'])
  })

  test('an editor marks a formula that could not be calculated, under their own name, and takes the mark off', () => {
    const { a, sheet, write, doc } = withSheet()
    expect(write(a, () => setInput(a, sheet, 0, 0, '=1+1'))).toBeNull()
    const [r, c] = [rowIds(a, sheet)[0]!, colIds(a, sheet)[0]!]
    const cell = cellsKv(a, sheet).get(`${r}:${c}`) as { f: string; refs: [] }
    const key = crashMarkKey(sheet, r, c)
    const mark = { mark: crashMark(cell), by: 'person' as const, user: 'u-owner', at: 1 }
    expect(write(a, () => setCrashMarks(a, [[key, mark]]))).toBeNull()
    expect(readCrashMarks(doc).get(key)).toBe(crashMark(cell))
    expect(write(a, () => clearCrashMarks(a, [key]))).toBeNull()
    expect(readCrashMarks(doc).size).toBe(0)
  })
})

describe('what the room refuses (only that update)', () => {
  const cases: [string, (t: ReturnType<typeof withSheet>) => void, string][] = [
    ['text content', (t) => t.a.getText('book').insert(0, 'x'), 'sheet.content-type'],
    ['a root a sheet does not have', (t) => t.a.getMap('cells').set('A1', 1), 'sheet.unknown-root'],
    ['a text type in the cells', (t) => (t.s.get('cells') as Y.Array<unknown>).push([new Y.Text('x')]), 'sheet.nested'],
    ['a map inside the rows', (t) => (t.s.get('rows') as Y.Map<unknown>).set('rAAAAAAAA', new Y.Map()), 'sheet.nested'],
    [
      'a value of another type',
      (t) => (t.s.get('cells') as Y.Array<unknown>).push([{ key: cellOf(t), val: { v: { x: 1 } } }]),
      'sheet.bad-cell',
    ],
    [
      'a value with an extra field',
      (t) => (t.s.get('cells') as Y.Array<unknown>).push([{ key: cellOf(t), val: { v: 1, html: '<b>' } }]),
      'sheet.bad-cell',
    ],
    [
      'a formula with a refused function',
      (t) => (t.s.get('cells') as Y.Array<unknown>).push([{ key: cellOf(t), val: { f: '=RAND()', refs: [] } }]),
      'sheet.bad-cell',
    ],
    [
      'a refused function written with a space and a prefix',
      (t) =>
        (t.s.get('cells') as Y.Array<unknown>).push([
          { key: cellOf(t), val: { f: '=_xlfn.WEBSERVICE ("x")', refs: [] } },
        ]),
      'sheet.bad-cell',
    ],
    [
      'a raw A1 reference instead of an ID',
      (t) => (t.s.get('cells') as Y.Array<unknown>).push([{ key: cellOf(t), val: { f: '=A1', refs: [] } }]),
      'sheet.bad-cell',
    ],
    [
      'a 3D reference',
      (t) =>
        (t.s.get('cells') as Y.Array<unknown>).push([
          { key: cellOf(t), val: { f: '=SUM(Sheet1:Sheet3!A1)', refs: [] } },
        ]),
      'sheet.bad-cell',
    ],
    [
      'a formula pointing at a row that is not in the book',
      (t) =>
        (t.s.get('cells') as Y.Array<unknown>).push([
          {
            key: cellOf(t),
            val: { f: '=0', refs: [{ k: 'cell', a: { r: 'rZZZZZZZZ', c: colIds(t.a, t.sheet)[0] } }] },
          },
        ]),
      'sheet.ref-missing',
    ],
    [
      'a cell key that is not a cell key',
      (t) => (t.s.get('cells') as Y.Array<unknown>).push([{ key: 'A1', val: { v: 1 } }]),
      'sheet.bad-key',
    ],
    [
      'an entry with an extra field',
      (t) => (t.s.get('cells') as Y.Array<unknown>).push([{ key: cellOf(t), val: { v: 1 }, x: 1 }]),
      'sheet.bad-entry',
    ],
    [
      'an unknown number format',
      (t) => (t.s.get('formats') as Y.Array<unknown>).push([{ key: cellOf(t), val: '[Red]0' }]),
      'sheet.bad-format',
    ],
    ['a bad sheet name', (t) => t.s.set('name', 'a:b'), 'sheet.bad-name'],
    ['a bad order key', (t) => t.s.set('order', ''), 'sheet.bad-order'],
    ['an unknown key on a sheet', (t) => t.s.set('color', 'red'), 'sheet.bad-sheet-key'],
    ['a value where the rows map goes', (t) => t.s.set('rows', 'x'), 'sheet.bad-sheet-key'],
    ['a column id in the rows', (t) => (t.s.get('rows') as Y.Map<unknown>).set('cAAAAAAAA', 'a0'), 'sheet.bad-id'],
    [
      'a deleted mark that is not true',
      (t) => (t.s.get('rowsGone') as Y.Map<unknown>).set(rowIds(t.a, t.sheet)[0]!, 1),
      'sheet.bad-gone',
    ],
    ['an unknown time zone', (t) => t.a.getMap('book').set('timezone', 'Mars/Base'), 'sheet.bad-book'],
    ['another key on the book', (t) => t.a.getMap('book').set('locale', 'ja'), 'sheet.bad-book'],
    ['a sheet that is not a map', (t) => t.a.getMap('sheets').set('sAAAAAAAA', 1), 'sheet.bad-sheet-key'],
    [
      'two live items of the same key in one update',
      (t) =>
        (t.s.get('cells') as Y.Array<unknown>).push([
          { key: cellOf(t), val: { v: 1 } },
          { key: cellOf(t), val: { v: 2 } },
        ]),
      'sheet.duplicate-key',
    ],
    ['replacing the rows map', (t) => t.s.set('rows', new Y.Map()), 'sheet.container-replaced'],
    ['replacing the cells array', (t) => t.s.set('cells', new Y.Array()), 'sheet.container-replaced'],
    ['replacing the whole sheet', (t) => t.a.getMap('sheets').set(t.sheet, new Y.Map()), 'sheet.container-replaced'],
    ['removing the cells array', (t) => t.s.delete('cells'), 'sheet.container-removed'],
    ['removing the sheet', (t) => t.a.getMap('sheets').delete(t.sheet), 'sheet.container-removed'],
    ['removing the name (not renaming)', (t) => t.s.delete('name'), 'sheet.key-removed'],
    [
      'removing a row id (not deleting the row)',
      (t) => (t.s.get('rows') as Y.Map<unknown>).delete(rowIds(t.a, t.sheet)[0]!),
      'sheet.key-removed',
    ],
    [
      'a mark that says it came from the server',
      (t) => t.a.getArray('crashMarks').push([{ key: markOf(t), val: { mark: '0000abcd', by: 'server', at: 1 } }]),
      'sheet.mark-author',
    ],
    [
      'a mark in somebody else’s name',
      (t) =>
        t.a
          .getArray('crashMarks')
          .push([{ key: markOf(t), val: { mark: '0000abcd', by: 'person', user: 'u-other', at: 1 } }]),
      'sheet.mark-author',
    ],
    [
      'a mark with a bad fingerprint',
      (t) =>
        t.a
          .getArray('crashMarks')
          .push([{ key: markOf(t), val: { mark: 'zz', by: 'person', user: 'u-owner', at: 1 } }]),
      'sheet.bad-mark',
    ],
    // TS-5: 書式と列の幅。
    [
      'a style that is not one of the fixed codes (a CSS value)',
      (t) => (t.s.get('styles') as Y.Array<unknown>).push([{ key: cellOf(t), val: 'fg=#ff0000' }]),
      'sheet.bad-style',
    ],
    [
      'a style written in another order',
      (t) => (t.s.get('styles') as Y.Array<unknown>).push([{ key: cellOf(t), val: 'i;b' }]),
      'sheet.bad-style',
    ],
    [
      'an empty style (taking a style off deletes the item)',
      (t) => (t.s.get('styles') as Y.Array<unknown>).push([{ key: cellOf(t), val: '' }]),
      'sheet.bad-style',
    ],
    [
      'two live styles of the same key in one update',
      (t) =>
        (t.s.get('styles') as Y.Array<unknown>).push([
          { key: cellOf(t), val: 'b' },
          { key: cellOf(t), val: 'i' },
        ]),
      'sheet.duplicate-key',
    ],
    [
      'a column width out of range',
      (t) => (t.s.get('colWidths') as Y.Map<unknown>).set(colIds(t.a, t.sheet)[0]!, 5000),
      'sheet.bad-width',
    ],
    [
      'a column width that is not a whole number',
      (t) => (t.s.get('colWidths') as Y.Map<unknown>).set(colIds(t.a, t.sheet)[0]!, 120.5),
      'sheet.bad-width',
    ],
    [
      'a column width under a row id',
      (t) => (t.s.get('colWidths') as Y.Map<unknown>).set(rowIds(t.a, t.sheet)[0]!, 120),
      'sheet.bad-id',
    ],
    [
      'a column width for a column the sheet never had',
      (t) => (t.s.get('colWidths') as Y.Map<unknown>).set('cZZZZZZZZ', 120),
      'sheet.width-col-missing',
    ],
    [
      'a map inside the widths',
      (t) => (t.s.get('colWidths') as Y.Map<unknown>).set('cAAAAAAAA', new Y.Map()),
      'sheet.nested',
    ],
    ['replacing the styles array', (t) => t.s.set('styles', new Y.Array()), 'sheet.container-replaced'],
    ['replacing the widths map', (t) => t.s.set('colWidths', new Y.Map()), 'sheet.container-replaced'],
    ['removing the styles array', (t) => t.s.delete('styles'), 'sheet.container-removed'],
    ['removing the widths map', (t) => t.s.delete('colWidths'), 'sheet.container-removed'],
    ['a widths array instead of a map', (t) => t.s.set('colWidths', new Y.Array()), 'sheet.nested'],
  ]

  function cellOf(t: ReturnType<typeof withSheet>) {
    return `${rowIds(t.a, t.sheet)[0]}:${colIds(t.a, t.sheet)[0]}`
  }
  function markOf(t: ReturnType<typeof withSheet>) {
    return crashMarkKey(t.sheet, rowIds(t.a, t.sheet)[0]!, colIds(t.a, t.sheet)[0]!)
  }

  test.each(cases)('%s', (_name, act, rule) => {
    const t = withSheet()
    const before = Y.encodeStateVector(t.doc)
    expect(t.write(t.a, () => act(t))).toBe(rule)
    // 部屋は何も書いていない。
    expect(Y.encodeStateVector(t.doc)).toEqual(before)
  })

  test('a person may not use the server’s client number', () => {
    const t = withSheet()
    const evil = new Y.Doc()
    evil.clientID = SHEET_SERVER_CLIENT
    Y.applyUpdate(evil, Y.encodeStateAsUpdate(t.doc))
    expect(t.write(evil, () => renameSheet(evil, t.sheet, 'X'))).toBe('sheet.server-client')
  })

  test('replacing the rows map from a screen that never saw it (no delete mark, same key) is refused too', () => {
    const t = withSheet()
    // 別の画面で同じシートの ID に、同じキーの型を作る（部屋の型を知らない更新）。どちらが勝っても片方が見えなくなる。
    const other = new Y.Doc()
    const s = new Y.Map<unknown>()
    other.getMap('sheets').set(t.sheet, s)
    expect(t.commit(Y.encodeStateAsUpdate(other))).toBe('sheet.container-replaced')
  })

  test('a deep nest of types is refused without a deep call', () => {
    const t = withSheet()
    const before = Y.encodeStateVector(t.a)
    t.a.transact(() => {
      let m = new Y.Map<unknown>()
      t.s.set('rows', m)
      for (let i = 0; i < 5000; i++) {
        const n = new Y.Map<unknown>()
        m.set('x', n)
        m = n
      }
    })
    expect(t.commit(Y.encodeStateAsUpdate(t.a, before))).not.toBeNull()
  })
})

describe('limits (live items, v07 6.2 and S25)', () => {
  test('cells, formats, rows, columns, sheets and marks are counted after the update; deleting makes room again', () => {
    const t = withSheet({ cells: 3, formats: 2, rows: 12, cols: 6, sheets: 2, marks: 1 })
    const { sheet, step } = t
    for (let i = 0; i < 3; i++) expect(step((c) => setInput(c, sheet, i, 0, String(i)))).toBeNull()
    expect(step((c) => setInput(c, sheet, 3, 0, '9'))).toBe('sheet.too-many-cells')
    // 上書きは数を増やさない。消すと、また書ける。
    expect(step((c) => setInput(c, sheet, 0, 0, 'x'))).toBeNull()
    expect(step((c) => setInput(c, sheet, 0, 0, ''))).toBeNull()
    expect(step((c) => setInput(c, sheet, 3, 0, '9'))).toBeNull()
    const f = (row: number) => ({ row, col: 1, numFmt: { kind: 'percent' as const, decimals: 0 } })
    expect(step((c) => setFormats(c, sheet, [f(0), f(1)]))).toBeNull()
    expect(step((c) => setFormats(c, sheet, [f(2)]))).toBe('sheet.too-many-formats')
    expect(step((c) => insertAxis(c, sheet, 'rows', 0, 2))).toBeNull()
    expect(step((c) => insertAxis(c, sheet, 'rows', 0, 1))).toBe('sheet.too-many-rows')
    expect(step((c) => insertAxis(c, sheet, 'cols', 0, 1))).toBeNull()
    expect(step((c) => insertAxis(c, sheet, 'cols', 0, 1))).toBe('sheet.too-many-cols')
    let b = ''
    expect(step((c) => (b = addSheet(c, 'B', 1, 1)))).toBeNull()
    expect(step((c) => addSheet(c, 'C', 1, 1))).toBe('sheet.too-many-sheets')
    expect(step((c) => deleteSheet(c, b))).toBeNull()
    expect(step((c) => addSheet(c, 'C', 1, 1))).toBeNull()
    // 消したシートを戻すと数が増えるので、数える。
    expect(step((c) => sheetsGone(c).delete(b))).toBe('sheet.too-many-sheets')
    const r = rowIds(t.doc, sheet)
    const cs = colIds(t.doc, sheet)
    const mk = (i: number) =>
      [crashMarkKey(sheet, r[i]!, cs[0]!), { mark: '0000abcd', by: 'person', user: 'u-owner', at: 1 }] as const
    expect(step((c) => setCrashMarks(c, [mk(0)]))).toBeNull()
    expect(step((c) => setCrashMarks(c, [mk(1)]))).toBe('sheet.too-many-marks')
    expect(countLive(t.doc, 'cells')).toBe(3)
    expect(countLive(t.doc, 'formats')).toBe(2)
  })

  test('cells in deleted sheets are not counted; bringing the sheet back counts them', () => {
    const t = withSheet({ cells: 2 })
    const { sheet, step } = t
    expect(step((c) => setInput(c, sheet, 0, 0, '1'))).toBeNull()
    expect(step((c) => setInput(c, sheet, 1, 0, '2'))).toBeNull()
    expect(step((c) => deleteSheet(c, sheet))).toBeNull()
    let b = ''
    expect(step((c) => (b = addSheet(c, 'B', 2, 2)))).toBeNull()
    expect(step((c) => setInput(c, b, 0, 0, '3'))).toBeNull()
    expect(countLive(t.doc, 'cells')).toBe(1)
    expect(step((c) => sheetsGone(c).delete(sheet))).toBe('sheet.too-many-cells')
  })
})

describe('held updates (the room cannot place them yet)', () => {
  test('a sheet and its cells sent in the wrong order: held, then checked when they land', () => {
    const room = makeRoom()
    const a = room.client()
    let sheet = ''
    const sv0 = Y.encodeStateVector(a)
    a.transact(() => (sheet = addSheet(a, 'S', 3, 3)))
    const first = Y.encodeStateAsUpdate(a, sv0)
    const sv1 = Y.encodeStateVector(a)
    setInput(a, sheet, 0, 0, '42')
    const second = Y.encodeStateAsUpdate(a, sv1)
    expect(room.commit(second)).toBeNull()
    expect(room.held.length).toBe(1)
    expect(room.commit(first)).toBeNull()
    expect(room.held.length).toBe(0)
    expect(readA1Book(room.doc)).toEqual(readA1Book(a))
  })

  test('a bad value inside a held update is taken back when it lands; the good ones stay', () => {
    const room = makeRoom()
    const a = room.client()
    let sheet = ''
    const sv0 = Y.encodeStateVector(a)
    a.transact(() => (sheet = addSheet(a, 'S', 3, 3)))
    const first = Y.encodeStateAsUpdate(a, sv0)
    const sv1 = Y.encodeStateVector(a)
    const r = rowIds(a, sheet)
    const c = colIds(a, sheet)
    a.transact(() => {
      ;(sheetsMap(a).get(sheet)!.get('cells') as Y.Array<unknown>).push([
        { key: `${r[0]}:${c[0]}`, val: { v: 1 } },
        { key: `${r[1]}:${c[0]}`, val: { v: { evil: true } } },
        { key: `${r[2]}:${c[0]}`, val: { f: '=RAND()', refs: [] } },
      ])
    })
    const second = Y.encodeStateAsUpdate(a, sv1)
    expect(room.commit(second)).toBeNull()
    expect(room.commit(first)).toBeNull()
    expect(room.held.length).toBe(0)
    expect([...slowRead(sheetsMap(room.doc).get(sheet)!.get('cells') as Y.Array<unknown>).keys()]).toEqual([
      `${r[0]}:${c[0]}`,
    ])
  })
})

describe('the room tidies up (only by item id; nobody else’s write is lost)', () => {
  test('cells written into a row someone else deleted at the same time are removed; the other cells stay', () => {
    const t = withSheet()
    const b = t.client()
    const r = rowIds(t.a, t.sheet)
    // a は2行目を消す。b は同時に（まだ知らずに）2行目と3行目に書く。
    expect(t.write(t.a, () => deleteAxis(t.a, t.sheet, 'rows', 1, 1))).toBeNull()
    expect(t.write(b, () => setInput(b, t.sheet, 1, 0, 'into the deleted row'), 'u-editor')).toBeNull()
    expect(t.write(b, () => setInput(b, t.sheet, 2, 0, 'kept'), 'u-editor')).toBeNull()
    const keys = [...cellsKv(t.doc, t.sheet).keys()]
    expect(keys).toEqual([`${r[2]}:${colIds(t.doc, t.sheet)[0]}`])
    t.sync()
    for (const d of [t.doc, t.a, b]) expect(readA1Book(d)).toEqual(readA1Book(t.doc))
    // b が、消した行のキーにもう一度書いても、片づく。同じ時に書いた、生きた行のセルは消えない。
    const late = new Y.Doc()
    Y.applyUpdate(late, Y.encodeStateAsUpdate(t.doc))
    expect(
      t.commit(
        (() => {
          const sv = Y.encodeStateVector(late)
          cellsKv(late, t.sheet).setMany([
            [`${r[1]}:${colIds(t.doc, t.sheet)[0]}`, { v: 'again' }],
            [`${r[3]}:${colIds(t.doc, t.sheet)[0]}`, { v: 'alive' }],
          ])
          return Y.encodeStateAsUpdate(late, sv)
        })(),
      ),
    ).toBeNull()
    expect([...cellsKv(t.doc, t.sheet).keys()].sort()).toEqual(
      [`${r[2]}:${colIds(t.doc, t.sheet)[0]}`, `${r[3]}:${colIds(t.doc, t.sheet)[0]}`].sort(),
    )
  })

  test('two people write the same cell at once: the room keeps one live item; everyone reads the same winner', () => {
    const t = withSheet()
    const b = t.client()
    setInput(t.a, t.sheet, 0, 0, 'from a')
    setInput(b, t.sheet, 0, 0, 'from b')
    const ua = Y.encodeStateAsUpdate(t.a, Y.encodeStateVector(t.doc))
    const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(t.doc))
    expect(t.commit(ua)).toBeNull()
    expect(t.commit(ub, 'person', 'u-editor')).toBeNull()
    t.sync()
    expect(cellsKv(t.doc, t.sheet).duplicateKeys()).toEqual([])
    expect(cellsKv(t.doc, t.sheet).liveCount()).toBe(1)
    expect(readA1Book(t.a)).toEqual(readA1Book(t.doc))
    expect(readA1Book(b)).toEqual(readA1Book(t.doc))
    expect(formatsKv(t.doc, t.sheet)?.liveCount()).toBe(0)
  })

  test('deleting a column also clears its number formats left by someone else at the same time', () => {
    const t = withSheet()
    const b = t.client()
    expect(t.write(t.a, () => deleteAxis(t.a, t.sheet, 'cols', 0, 1))).toBeNull()
    expect(
      t.write(
        b,
        () => setFormats(b, t.sheet, [{ row: 0, col: 0, numFmt: { kind: 'percent', decimals: 0 } }]),
        'u-editor',
      ),
    ).toBeNull()
    expect(formatsKv(t.doc, t.sheet)?.liveCount()).toBe(0)
  })
})

// レビュー 1往復めの 1（重い）: マップのキーに置く項目は、Yjs が当てる時に、そのキーの今の項目（左）を消す。消す印に載らない
// ので、中身が「消した印」の項目で、入れ物・名前・順の印・シートを消せた。
describe('review 1: an item placed on a map key removes the item on its left, without a delete mark', () => {
  /** 部屋の文書の、入れ物のキーの今の生きた項目の番号。 */
  const liveId = (m: Y.Map<unknown>, key: string) => {
    const it = (m as unknown as { _map: Map<string, Y.Item> })._map.get(key)!
    return { client: it.id.client, clock: it.id.clock }
  }
  const roomSheet = (t: ReturnType<typeof withSheet>) => sheetsMap(t.doc).get(t.sheet) as Y.Map<unknown>
  const EVIL_CLIENT = 888_888

  test.each([
    ['rows', 'sheet.container-removed'],
    ['cells', 'sheet.container-removed'],
    ['name', 'sheet.key-removed'],
    ['order', 'sheet.key-removed'],
  ])('a deleted-content item on the sheet key %s is refused; the sheet stays', (key, rule) => {
    const t = withSheet()
    const before = readA1Book(t.doc)
    const upd = craft(EVIL_CLIENT, 0, [deletedItem(1, { origin: liveId(roomSheet(t), key) })])
    expect(t.commit(upd)).toBe(rule)
    expect(readA1Book(t.doc)).toEqual(before)
  })

  test('a deleted-content item on the sheet id (after a cell was written) is refused; the sheet stays', () => {
    const t = withSheet()
    expect(t.step((c) => setInput(c, t.sheet, 0, 0, '1'))).toBeNull()
    const before = readA1Book(t.doc)
    const upd = craft(EVIL_CLIENT, 0, [deletedItem(1, { origin: liveId(sheetsMap(t.doc), t.sheet) })])
    expect(t.commit(upd)).toBe('sheet.container-removed')
    expect(readA1Book(t.doc)).toEqual(before)
  })

  test('a deleted-content item on a row id is refused (the row stays)', () => {
    const t = withSheet()
    const rows = roomSheet(t).get('rows') as Y.Map<unknown>
    const r0 = rowIds(t.doc, t.sheet)[0]!
    expect(t.commit(craft(EVIL_CLIENT, 0, [deletedItem(1, { origin: liveId(rows, r0) })]))).toBe('sheet.key-removed')
    expect(rowIds(t.doc, t.sheet)[0]).toBe(r0)
  })

  test('two steps through the held path: the held item that would land on the name is caught when its dependency arrives', () => {
    const t = withSheet()
    // 1) (c,1) の消した印の中身。左は、まだ無い (c,0)。場所が分からないので保留になる。
    const second = craft(EVIL_CLIENT, 1, [deletedItem(1, { origin: { client: EVIL_CLIENT, clock: 0 } })])
    expect(t.commit(second)).toBeNull()
    expect(t.held.length).toBe(1)
    // 2) (c,0) は名前の上書き（形は正しい）。当てると、待っていた (c,1) も当たり、名前が消える → 断る。
    const first = craft(EVIL_CLIENT, 0, [anyItem(['Renamed'], { origin: liveId(roomSheet(t), 'name') })])
    // 写しで名前が消えるので断る（名前を消すだけの更新として、または、待っていた項目が当たって構造が崩れるとして）。
    expect(['sheet.key-removed', 'sheet.held-removed']).toContain(t.commit(first) as string)
    expect(roomSheet(t).get('name')).toBe('Sheet1')
  })

  test('the same two steps with a bad value held behind the rename are caught too (taking it back later would empty the name)', () => {
    const t = withSheet()
    const second = craft(EVIL_CLIENT, 1, [anyItem([{ not: 'a name' }], { origin: { client: EVIL_CLIENT, clock: 0 } })])
    expect(t.commit(second)).toBeNull()
    const first = craft(EVIL_CLIENT, 0, [anyItem(['Renamed'], { origin: liveId(roomSheet(t), 'name') })])
    expect(t.commit(first)).toBe('sheet.held-removed')
    expect(roomSheet(t).get('name')).toBe('Sheet1')
  })

  test('a person may not delete clocks the room does not have yet (they would delete someone’s item when it arrives)', () => {
    const t = withSheet()
    const b = t.client()
    const future = Y.getState(t.doc.store, b.clientID) + 5
    const upd = craft(EVIL_CLIENT, 0, [], new Map([[b.clientID, [[future, 3]]]]))
    expect(t.commit(upd)).toBe('sheet.future-delete')
  })

  test('a screen that renames twice before sending (the first item is already gone) still passes', () => {
    const t = withSheet()
    const c = t.client()
    const sv = Y.encodeStateVector(c)
    renameSheet(c, t.sheet, 'One')
    renameSheet(c, t.sheet, 'Two')
    expect(t.commit(Y.encodeStateAsUpdate(c, sv))).toBeNull()
    expect(roomSheet(t).get('name')).toBe('Two')
  })
})

// レビュー 2往復めの 1（重い）: 保留の項目を、ほかの人の「これから来る」番号に付けると、その人の項目が届いた時に当たり、その人が
// 作る入れ物（新しいシートの rows など）を左として消せた。
describe('review 2: items may not hang on another person’s clocks the room has not seen', () => {
  test('a deleted-content item on the victim’s next rows item is refused; the victim’s new sheet keeps its rows', () => {
    const room = makeRoom()
    const victim = room.client()
    const sv = Y.encodeStateVector(victim)
    let sheet = ''
    victim.transact(() => (sheet = addSheet(victim, 'New', 3, 3)))
    const upd = Y.encodeStateAsUpdate(victim, sv)
    const rowsItem = (sheetsMap(victim).get(sheet) as unknown as { _map: Map<string, Y.Item> })._map.get('rows')!
    const evil = craft(888_888, 0, [
      deletedItem(1, { origin: { client: rowsItem.id.client, clock: rowsItem.id.clock } }),
    ])
    expect(room.commit(evil)).toBe('sheet.future-origin')
    expect(room.commit(upd)).toBeNull()
    expect(sheetsMap(room.doc).get(sheet)!.get('rows')).toBeInstanceOf(Y.Map)
    expect(room.held.length).toBe(0)
  })

  test('the same with a parent id and with a right neighbour is refused', () => {
    const room = makeRoom()
    const future = { client: 424_242, clock: 5 }
    expect(room.commit(craft(888_888, 0, [anyItem([1], { parentId: future, key: 'name' })]))).toBe(
      'sheet.future-origin',
    )
    expect(room.commit(craft(888_888, 0, [deletedItem(1, { rightOrigin: future })]))).toBe('sheet.future-origin')
  })

  test('a person’s own later items waiting on their own earlier update are still held (and land)', () => {
    const room = makeRoom()
    const a = room.client()
    const sv0 = Y.encodeStateVector(a)
    let sheet = ''
    a.transact(() => (sheet = addSheet(a, 'S', 2, 2)))
    const first = Y.encodeStateAsUpdate(a, sv0)
    const sv1 = Y.encodeStateVector(a)
    renameSheet(a, sheet, 'Renamed')
    const second = Y.encodeStateAsUpdate(a, sv1)
    expect(room.commit(second)).toBeNull()
    expect(room.held.length).toBe(1)
    expect(room.commit(first)).toBeNull()
    expect(sheetsMap(room.doc).get(sheet)!.get('name')).toBe('Renamed')
  })
})

// TS-5: 書式（styles の配列）・列の幅（colWidths）・シートの並べ替え。部屋の決まりを足したので、2人が同時に操作しても壊れない
// ことと、人の書き込みの検査（断る形は上の表）を見張る。
describe('TS-5: styles, column widths and sheet order in the room', () => {
  test('a person may set and clear styles and widths, move a sheet, and the room reads the same', () => {
    const { a, sheet, write, doc, sync } = withSheet()
    expect(
      write(a, () =>
        patchStyles(
          a,
          sheet,
          [
            { row: 0, col: 0 },
            { row: 1, col: 1 },
          ],
          { bold: true, fill: 'yellow' },
        ),
      ),
    ).toBeNull()
    expect(write(a, () => setColumnWidths(a, sheet, [{ col: 2, width: 240 }]))).toBeNull()
    let second = ''
    expect(write(a, () => (second = addSheet(a, 'Two')))).toBeNull()
    expect(write(a, () => moveSheet(a, second, 0))).toBeNull()
    expect(write(a, () => setStyles(a, sheet, [{ row: 0, col: 0, style: null }]))).toBeNull()
    expect(write(a, () => setColumnWidths(a, sheet, [{ col: 2, width: null }]))).toBeNull()
    sync()
    expect(readStyles(doc, sheet)).toEqual(readStyles(a, sheet))
    expect(readStyles(doc, sheet).size).toBe(1)
    expect(readColWidths(doc, sheet).size).toBe(0)
    expect(readBookView(doc).sheets.map((s) => s.name)).toEqual(['Two', 'Sheet1'])
  })

  test('a sheet made before TS-5 (no styles, no widths) gets them on first use', () => {
    const t = withSheet()
    // TS-5 より前の形を、部屋の外で作って、部屋の更新として入れる（部屋の人の更新では、入れ物を消せない）。
    const room = t.commit
    const old = new Y.Doc()
    old.clientID = 4242
    let sid = ''
    old.transact(() => {
      sid = addSheet(old, 'Old', 5, 5)
      const s = sheetsMap(old).get(sid) as Y.Map<unknown>
      s.delete('styles')
      s.delete('colWidths')
    })
    expect(room(Y.encodeStateAsUpdate(old), 'room')).toBeNull()
    const b = t.client()
    expect(stylesKv(b, sid)).toBeNull()
    expect(t.write(b, () => patchStyles(b, sid, [{ row: 0, col: 0 }], { italic: true }))).toBeNull()
    expect(t.write(b, () => setColumnWidths(b, sid, [{ col: 0, width: 90 }]))).toBeNull()
    expect(readStyles(t.doc, sid).size).toBe(1)
    expect(readColWidths(t.doc, sid).size).toBe(1)
  })

  test('at the same time: one person styles, one writes the value, one sets the number format: all three stay', () => {
    const t = withSheet()
    const b = t.client()
    const c = t.client()
    patchStyles(t.a, t.sheet, [{ row: 2, col: 2 }], { bold: true })
    setInput(b, t.sheet, 2, 2, '1234')
    setFormats(c, t.sheet, [{ row: 2, col: 2, numFmt: { kind: 'currency' } }])
    const ups = [t.a, b, c].map((d) => Y.encodeStateAsUpdate(d, Y.encodeStateVector(t.doc)))
    expect(t.commit(ups[0]!)).toBeNull()
    expect(t.commit(ups[1]!, 'person', 'u-editor')).toBeNull()
    expect(t.commit(ups[2]!, 'person', 'u-editor2')).toBeNull()
    t.sync()
    for (const d of [t.doc, t.a, b, c]) {
      expect(readA1Book(d)).toEqual(readA1Book(t.doc))
      expect(readStyles(d, t.sheet)).toEqual(readStyles(t.doc, t.sheet))
    }
    const cell = readA1Book(t.doc).sheets[0]!.cells.find((x) => x.row === 2 && x.col === 2)!
    expect(cell).toMatchObject({ input: '1234', numFmt: { kind: 'currency' } })
    expect([...readStyles(t.doc, t.sheet).values()]).toEqual([{ bold: true }])
  })

  test('two people style the same cell at once: one live item stays, everyone reads the same', () => {
    const t = withSheet()
    const b = t.client()
    patchStyles(t.a, t.sheet, [{ row: 0, col: 0 }], { bold: true })
    patchStyles(b, t.sheet, [{ row: 0, col: 0 }], { color: 'red' })
    const ua = Y.encodeStateAsUpdate(t.a, Y.encodeStateVector(t.doc))
    const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(t.doc))
    expect(t.commit(ua)).toBeNull()
    expect(t.commit(ub, 'person', 'u-editor')).toBeNull()
    t.sync()
    expect(stylesKv(t.doc, t.sheet)!.duplicateKeys()).toEqual([])
    expect(stylesKv(t.doc, t.sheet)!.liveCount()).toBe(1)
    expect(readStyles(t.a, t.sheet)).toEqual(readStyles(t.doc, t.sheet))
    expect(readStyles(b, t.sheet)).toEqual(readStyles(t.doc, t.sheet))
  })

  test('deleting a column at the same time as someone styles it or sets its width: the delete wins, the writer is not stopped', () => {
    const t = withSheet()
    const b = t.client()
    expect(t.write(t.a, () => deleteAxis(t.a, t.sheet, 'cols', 1, 1))).toBeNull()
    expect(
      t.write(
        b,
        () => {
          patchStyles(b, t.sheet, [{ row: 0, col: 1 }], { fill: 'blue' })
          setColumnWidths(b, t.sheet, [{ col: 1, width: 300 }])
        },
        'u-editor',
      ),
    ).toBeNull()
    expect(stylesKv(t.doc, t.sheet)!.liveCount()).toBe(0)
    expect(readColWidths(t.doc, t.sheet).size).toBe(0)
    t.sync()
    expect(readColWidths(b, t.sheet).size).toBe(0)
  })

  test('deleting and moving the same column at once: the delete wins (the column stays deleted)', () => {
    const t = withSheet()
    const b = t.client()
    const target = colIds(t.a, t.sheet)[1]!
    expect(t.write(t.a, () => deleteAxis(t.a, t.sheet, 'cols', 1, 1))).toBeNull()
    expect(t.write(b, () => moveAxis(b, t.sheet, 'cols', 1, 1, 4), 'u-editor')).toBeNull()
    t.sync()
    for (const d of [t.doc, t.a, b]) expect(colIds(d, t.sheet)).not.toContain(target)
    expect(colIds(t.a, t.sheet)).toEqual(colIds(t.doc, t.sheet))
  })

  test('two people move sheets at once: everyone has the same order and no sheet is lost', () => {
    const t = withSheet()
    let s2 = ''
    let s3 = ''
    expect(
      t.write(t.a, () => {
        s2 = addSheet(t.a, 'B')
        s3 = addSheet(t.a, 'C')
      }),
    ).toBeNull()
    const b = t.client()
    moveSheet(t.a, s3, 0)
    moveSheet(b, s2, 0)
    const ua = Y.encodeStateAsUpdate(t.a, Y.encodeStateVector(t.doc))
    const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(t.doc))
    expect(t.commit(ua)).toBeNull()
    expect(t.commit(ub, 'person', 'u-editor')).toBeNull()
    t.sync()
    const names = (d: Y.Doc) => readBookView(d).sheets.map((s) => s.name)
    expect(names(t.a)).toEqual(names(t.doc))
    expect(names(b)).toEqual(names(t.doc))
    expect([...names(t.doc)].sort()).toEqual(['B', 'C', 'Sheet1'])
  })

  test('styles are counted on their own (empty cells cannot hold more than the limit)', () => {
    const t = withSheet({ styles: 3 })
    expect(
      t.step((c) =>
        patchStyles(
          c,
          t.sheet,
          [0, 1, 2].map((col) => ({ row: 0, col })),
          { bold: true },
        ),
      ),
    ).toBeNull()
    expect(t.step((c) => patchStyles(c, t.sheet, [{ row: 1, col: 0 }], { bold: true }))).toBe('sheet.too-many-styles')
    // 書式を外すと空きができる。
    expect(t.step((c) => setStyles(c, t.sheet, [{ row: 0, col: 0, style: null }]))).toBeNull()
    expect(t.step((c) => patchStyles(c, t.sheet, [{ row: 1, col: 0 }], { bold: true }))).toBeNull()
  })
})
