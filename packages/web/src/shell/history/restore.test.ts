// 戻した後の「元に戻す」の行き先の選び方（T2b-3a。SPEC v06 R26）。
import { describe, expect, test } from 'bun:test'
import { pickUndoTarget, previousOf } from './restore'

const v = (versionNo: number, rev: number) => ({ versionNo, rev })

describe('pickUndoTarget（T2b-3a）', () => {
  test('ふつう: 戻す前に写した版（ひとつ前）', () => {
    expect(pickUndoTarget(v(6, 61), [v(6, 61), v(5, 60), v(4, 40), v(3, 30)])).toBe(5)
  })
  test('写さなかった（版になっていない直しが無い）: 戻す直前の今の版', () => {
    expect(pickUndoTarget(v(4, 31), [v(4, 31), v(3, 30), v(2, 20)])).toBe(3)
  })
  test('写した版と戻した版の間に、前から書きかけていた古い自動の写しが入った: 番号でなく rev で、写した版を選ぶ', () => {
    // 版5（rev 55）は、戻す前に写した版6（rev 60）より古い中身。戻した版は7（rev 61）。
    expect(pickUndoTarget(v(7, 61), [v(7, 61), v(6, 55), v(5, 60), v(4, 40)])).toBe(5)
  })
  test('何も変わらない戻し（rev が同じ）: 同じ rev の版のうち、番号の大きいほう', () => {
    expect(pickUndoTarget(v(5, 40), [v(5, 40), v(4, 40), v(3, 40), v(2, 20)])).toBe(4)
  })
  test('戻した後に足された版（rev も番号も大きい）は選ばない', () => {
    expect(pickUndoTarget(v(5, 50), [v(8, 80), v(7, 70), v(6, 60), v(5, 50), v(4, 40)])).toBe(4)
  })
  test('当たる版が無ければ null（呼ぶ側がひとつ前にする）', () => {
    expect(pickUndoTarget(v(5, 50), [])).toBeNull()
    expect(pickUndoTarget(v(5, 50), [v(5, 50), v(6, 60)])).toBeNull()
  })
})

describe('previousOf（一覧が読めないとき）', () => {
  test('戻してできた版のひとつ前。無い・番号が変なら null', () => {
    expect(previousOf({ versionNo: 6 })).toBe(5)
    expect(previousOf({ versionNo: 1 })).toBeNull()
    expect(previousOf({ versionNo: Number.NaN })).toBeNull()
    expect(previousOf({ versionNo: 2.5 })).toBeNull()
    expect(previousOf({} as { versionNo: number })).toBeNull()
  })
})

describe('beforeOf（TC-8）: 部屋が答えた「戻す直前の版」', () => {
  test('戻してできた版より前の、正の整数だけを使う', async () => {
    const { beforeOf } = await import('./restore')
    expect(beforeOf({ versionNo: 6, beforeRestore: 5 })).toBe(5)
    expect(beforeOf({ versionNo: 6, beforeRestore: 1 })).toBe(1)
    for (const bad of [6, 7, 0, -1, 2.5, null, undefined, Number.NaN, '5' as never]) {
      expect(beforeOf({ versionNo: 6, beforeRestore: bad })).toBeNull()
    }
  })
})
