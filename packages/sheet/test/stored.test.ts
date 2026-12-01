// 部屋の検査（TS-2 が呼ぶ）: 保存の形の式。悪い画面が送りうる形を、全部断る。正しく作った形は、全部通す。
import { describe, expect, test } from 'bun:test'
import { assignSheetNames, isValidSheetName, makeAxis } from '../src/book'
import { checkStoredFormula, storeFormula } from '../src/formula'
import { cellKey, isColId, isRowId, isSheetId, newId, parseCellKey } from '../src/ids'
import { compareOrder, initialKeys, isOrderKey, keyBetween, keysBetween } from '../src/order'
import { seededRandom, TestBook } from './helpers'

const R = 'rAAAAAAAA'
const R2 = 'rBBBBBBBB'
const C = 'cAAAAAAAA'
const C2 = 'cBBBBBBBB'
const S = 'sAAAAAAAA'
const O = ''
const X = ''
const cellRef = { k: 'cell', a: { r: R, c: C } }
const colsRef = { k: 'cols', a: { c: C }, b: { c: C2 } }

describe('正しく作った形は通る', () => {
  const FORMULAS = [
    '=A1',
    '=$A$1+B$2*$C3',
    '=SUM(A1:C5)',
    '=SUM(A:B)+SUM(2:3)',
    "='My Sheet'!A1+Sheet1!B2:C3",
    '=IF(A1>1,"x:y",B2)',
    '=SUM( A1 : B2 )',
    '=A1#',
    '=LET(x,A1,x*2)',
    '="A1"&B1',
    '=-A1',
    '=A1:B2 B1:C3',
    '=NOW()+1',
    '=1',
    '={1,2;3,4}',
  ]
  test.each(FORMULAS)('%s', (f) => {
    const b = new TestBook(11)
    const s1 = b.addSheet('Sheet1', 20, 10)
    b.addSheet('My Sheet', 20, 10)
    const r = storeFormula(b.view(), s1, f)
    expect(r.ok).toBe(true)
    if (r.ok) expect(checkStoredFormula(r.cell)).toEqual({ ok: true })
  })
})

describe('悪い形は断る', () => {
  const BAD: [string, unknown, string][] = [
    ['オブジェクトでない', '=1', 'shape'],
    ['余計なキー', { f: '=1', refs: [], x: 1 }, 'shape'],
    ['= で始まらない', { f: '1', refs: [] }, 'shape'],
    ['refs が配列でない', { f: '=1', refs: {} }, 'shape'],
    ['長すぎる', { f: `=${'1'.repeat(8000)}`, refs: [] }, 'too_long'],
    ['参照が多すぎる', { f: '=1', refs: Array(2001).fill(cellRef) }, 'too_many_refs'],
    ['ID の形が違う', { f: `=${O}0${X}`, refs: [{ k: 'cell', a: { r: 'r1', c: C } }] }, 'bad_ref'],
    ['行と列の ID が逆', { f: `=${O}0${X}`, refs: [{ k: 'cell', a: { r: C, c: R } }] }, 'bad_ref'],
    ['シートの ID の形が違う', { f: `=${O}0${X}`, refs: [{ s: 'x', ...cellRef }] }, 'bad_ref'],
    ['種類が違う', { f: `=${O}0${X}`, refs: [{ k: 'sheet', a: { r: R, c: C } }] }, 'bad_ref'],
    ['セルに b がある', { f: `=${O}0${X}`, refs: [{ ...cellRef, b: { r: R, c: C } }] }, 'bad_ref'],
    ['列全体に行がある', { f: `=${O}0${X}`, refs: [{ k: 'cols', a: { r: R, c: C }, b: { c: C } }] }, 'bad_ref'],
    ['範囲に b が無い', { f: `=${O}0${X}`, refs: [{ k: 'range', a: { r: R, c: C } }] }, 'bad_ref'],
    ['$ だけあって ID が無い', { f: `=${O}0${X}`, refs: [{ k: 'cols', a: { c: C, ar: 1 }, b: { c: C } }] }, 'bad_ref'],
    ['$ の値が 1 でない', { f: `=${O}0${X}`, refs: [{ k: 'cell', a: { r: R, c: C, ar: true } }] }, 'bad_ref'],
    ['端に余計なキー', { f: `=${O}0${X}`, refs: [{ k: 'cell', a: { r: R, c: C, z: 1 } }] }, 'bad_ref'],
    ['印の番号が範囲の外', { f: `=${O}1${X}`, refs: [cellRef] }, 'placeholder'],
    ['印の番号の頭に 0', { f: `=${O}00${X}`, refs: [cellRef] }, 'placeholder'],
    ['閉じの印だけ', { f: `=1${X}`, refs: [] }, 'placeholder'],
    ['閉じていない印', { f: `=${O}0`, refs: [cellRef] }, 'placeholder'],
    ['印の後に語の字（A:RAN + D() → RAND()）', { f: `=${O}0${X}D()`, refs: [colsRef] }, 'placeholder'],
    ['印の後に (', { f: `=${O}0${X}()`, refs: [cellRef] }, 'placeholder'],
    ['印の後に !', { f: `=${O}0${X}!A1`, refs: [cellRef] }, 'placeholder'],
    ['印の前に語の字', { f: `=X${O}0${X}`, refs: [cellRef] }, 'placeholder'],
    ['印の前に $', { f: `=$${O}0${X}`, refs: [cellRef] }, 'placeholder'],
    ["印の前に '", { f: `='${O}0${X}`, refs: [cellRef] }, 'placeholder'],
    ['生の参照が混じる', { f: `=${O}0${X}+B7`, refs: [cellRef] }, 'raw_ref'],
    ['生のシートつき参照', { f: `=${O}0${X}+Sheet1!B7`, refs: [cellRef] }, 'raw_ref'],
    ['印が文字列の中', { f: `="${O}0${X}"`, refs: [cellRef] }, 'raw_ref'],
    ['断る関数', { f: `=RAND()+${O}0${X}`, refs: [cellRef] }, 'formula'],
    ['断る関数（全角の空白）', { f: '=RAND　()', refs: [] }, 'formula'],
    ['3D', { f: '=Sheet1:Sheet3!A1', refs: [] }, 'formula'],
    ['角かっこ', { f: '=[x.xlsx]Sheet1!A1', refs: [] }, 'formula'],
    ['R1C1', { f: '=R1C1', refs: [] }, 'formula'],
    ['閉じていない文字列', { f: '="abc', refs: [] }, 'formula'],
    ['2つの印がくっついて1つの範囲になる', { f: `=${O}0${X}:${O}1${X}`, refs: [cellRef, cellRef] }, 'raw_ref'],
  ]
  test.each(BAD)('%s', (_name, cell, code) => {
    const r = checkStoredFormula(cell)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe(code as never)
  })

  test('シートの ID つきの、正しい形は通る（形だけを見る。シートが在るかは部屋が見る）', () => {
    expect(
      checkStoredFormula({
        f: `=${O}0${X}+${O}1${X}`,
        refs: [
          { s: S, ...cellRef },
          { k: 'range', a: { r: R, c: C }, b: { r: R2, c: C2, ar: 1 } },
        ],
      }),
    ).toEqual({ ok: true })
  })
})

describe('ID・順の印・シートの名前', () => {
  test('ID の形', () => {
    const rnd = seededRandom(1)
    for (let i = 0; i < 100; i++) {
      expect(isRowId(newId('r', rnd))).toBe(true)
      expect(isColId(newId('c', rnd))).toBe(true)
      expect(isSheetId(newId('s', rnd))).toBe(true)
    }
    expect(isRowId(newId('c'))).toBe(false)
    expect(isRowId('r1234567')).toBe(false)
    expect(isRowId('r12345678!')).toBe(false)
    expect(parseCellKey(cellKey(R, C))).toEqual({ rowId: R, colId: C })
    for (const bad of [`${C}:${R}`, `${R}:${C}x`, `${R}-${C}`, 1, null]) expect(parseCellKey(bad)).toBeNull()
  })

  test('同じ所に2人が入れても、印は重ならず、間にまた入れられる（乱数の尾）', () => {
    const a = seededRandom(1)
    const b = seededRandom(2)
    const [lo, hi] = initialKeys(2)
    for (let i = 0; i < 500; i++) {
      const ka = keyBetween(lo, hi, a)
      const kb = keyBetween(lo, hi, b)
      expect(ka).not.toBe(kb)
      for (const k of [ka, kb]) {
        expect(k > lo && k < hi).toBe(true)
        expect(isOrderKey(k)).toBe(true)
      }
      const [x, y] = ka < kb ? [ka, kb] : [kb, ka]
      const mid = keyBetween(x, y, a)
      expect(mid > x && mid < y).toBe(true)
    }
  })

  test('同じ所へ何度も入れても、並びが保たれる', () => {
    const rnd = seededRandom(3)
    let keys = initialKeys(3)
    for (let i = 0; i < 300; i++) {
      const at = Math.floor(rnd() * (keys.length + 1))
      const k = keyBetween(keys[at - 1] ?? null, keys[at] ?? null, rnd)
      keys = [...keys.slice(0, at), k, ...keys.slice(at)]
    }
    expect([...keys].sort()).toEqual(keys)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keysBetween(null, null, 5, rnd)).toHaveLength(5)
  })

  test('印の形の検査', () => {
    expect(isOrderKey('a0')).toBe(true)
    for (const bad of ['', 'a0 ', 'a00', '!', 'a'.repeat(65), 1, null]) expect(isOrderKey(bad)).toBe(false)
    expect(compareOrder('a0', 'r2', 'a0', 'r1')).toBe(1)
  })

  test('並び: 消したものは live に無く、all には残る', () => {
    const ax = makeAxis(
      [
        ['r3', 'a2'],
        ['r1', 'a0'],
        ['r2', 'a1'],
      ],
      (id) => id === 'r2',
    )
    expect(ax.all).toEqual(['r1', 'r2', 'r3'])
    expect(ax.live).toEqual(['r1', 'r3'])
    expect(ax.index.get('r3')).toBe(1)
  })

  test('シートの名前の決まり', () => {
    expect(isValidSheetName('売上 2026')).toBe(true)
    for (const bad of ['', 'x'.repeat(32), 'a[b', 'a:b', 'a/b', 'a?b', 'a*b', "'x", "x'", ' x', 'x\n', 'a', 1])
      expect(isValidSheetName(bad)).toBe(false)
    expect(assignSheetNames(['A', 'a', 'A', 'x[y]', 'Sheet', 'x'.repeat(31), 'X'.repeat(31)])).toEqual([
      'A',
      'a (2)',
      'A (3)',
      'Sheet',
      'Sheet (2)',
      'x'.repeat(31),
      `${'X'.repeat(27)} (2)`,
    ])
  })
})
