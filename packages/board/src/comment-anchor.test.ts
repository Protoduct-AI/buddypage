// T3b-1: ボードのコメントの位置の形。
import { describe, expect, test } from 'bun:test'
import { BOARD_POINT_LIMIT, anchorElementId, boardThreadPlace, isBoardAnchor, parseBoardAnchor } from './comment-anchor'

describe('parseBoardAnchor', () => {
  test('accepts an element or a point, and returns a clean copy', () => {
    expect(parseBoardAnchor({ board: 1, element: 'abc_-1' })).toEqual({ board: 1, element: 'abc_-1' })
    expect(parseBoardAnchor({ board: 1, point: { x: 1.23456, y: -7 } })).toEqual({ board: 1, point: { x: 1.23, y: -7 } })
    expect(anchorElementId({ board: 1, element: 'e1' })).toBe('e1')
    expect(anchorElementId({ board: 1, point: { x: 0, y: 0 } })).toBeNull()
  })

  test('refuses other shapes', () => {
    const bad: unknown[] = [
      null,
      'e1',
      [],
      { element: 'e1' },
      { board: 2, element: 'e1' },
      { board: 1, element: 'has space' },
      { board: 1, element: 'x'.repeat(65) },
      { board: 1, element: 'e1', extra: true },
      { board: 1, element: 'e1', point: { x: 0, y: 0 } },
      { board: 1, point: { x: 0 } },
      { board: 1, point: { x: 0, y: 0, z: 0 } },
      { board: 1, point: { x: Number.NaN, y: 0 } },
      { board: 1, point: { x: '1', y: 0 } },
      { board: 1, point: { x: BOARD_POINT_LIMIT + 1, y: 0 } },
      // 文書の位置（Yjs の相対の位置）は、ボードの位置ではない。
      { v: 1, start: 'x', end: 'y' },
    ]
    for (const v of bad) expect([v, isBoardAnchor(v)]).toEqual([v, false])
  })
})

describe('boardThreadPlace', () => {
  const live = new Set(['e1'])
  test('element, point, detached, board', () => {
    expect(boardThreadPlace({ board: 1, element: 'e1' }, live)).toEqual({ at: 'element', element: 'e1' })
    expect(boardThreadPlace({ board: 1, element: 'gone' }, live)).toEqual({ at: 'detached', element: 'gone' })
    expect(boardThreadPlace({ board: 1, element: 'gone' }, null)).toEqual({ at: 'element', element: 'gone' })
    expect(boardThreadPlace({ board: 1, point: { x: 1, y: 2 } }, live)).toEqual({ at: 'point', point: { x: 1, y: 2 } })
    expect(boardThreadPlace(null, live)).toEqual({ at: 'board' })
    // R9 の前の、形を見ていない位置: 位置の無いコメント（X17 の d）。
    expect(boardThreadPlace({ anything: 'old' }, live)).toEqual({ at: 'detached' })
  })
})
