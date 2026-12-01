// T3a-6: 下の浮く道具の帯の決まり（tools.ts）。DOM も Excalidraw も使わない。
import { describe, expect, test } from 'bun:test'
import { NOTE_COLORS, SIZES } from '@app/board'
import {
  type AgentActivity,
  BOARD_TOOLS,
  excalidrawToolFor,
  IDLE,
  NOTE_SIZE,
  noteSkeleton,
  shapeOf,
  stepActivity,
  toolOf,
  viewportCenter,
} from './tools'

describe('tools (W2)', () => {
  test('the bar has exactly the eight stage 3a tools, and no stamp, comment or AI', () => {
    expect([...BOARD_TOOLS]).toEqual(['selection', 'hand', 'text', 'frame', 'note', 'freedraw', 'shape', 'arrow'])
  })

  test('each tool maps to an Excalidraw tool and back (the shape keeps its form; the note is a custom tool)', () => {
    for (const tool of BOARD_TOOLS) {
      for (const shape of ['rectangle', 'ellipse', 'diamond'] as const) {
        const chosen = excalidrawToolFor(tool, shape)
        expect(toolOf(chosen)).toBe(tool)
        if (tool === 'shape') expect(chosen).toEqual({ type: shape })
      }
    }
    expect(excalidrawToolFor('note', 'rectangle')).toEqual({ type: 'custom', customType: 'note' })
  })

  test('Excalidraw tools that are not on the bar press nothing (eraser, line, laser, lasso, other custom tools)', () => {
    for (const type of ['eraser', 'line', 'laser', 'lasso', 'image', 'embeddable', 'magicframe']) {
      expect(toolOf({ type })).toBeNull()
    }
    expect(toolOf({ type: 'custom', customType: 'stamp' })).toBeNull()
    expect(toolOf(null)).toBeNull()
    expect(shapeOf({ type: 'ellipse' })).toBe('ellipse')
    expect(shapeOf({ type: 'arrow' })).toBeNull()
  })
})

describe('sticky notes placed from the bar', () => {
  test('a note is a yellow, line-less, rounded square as wide as the agent’s notes, centred on the point', () => {
    const n = noteSkeleton({ x: 500, y: 300 })
    expect(n).toMatchObject({
      type: 'rectangle',
      width: SIZES.note.w,
      height: SIZES.note.w,
      backgroundColor: NOTE_COLORS.yellow,
      strokeColor: NOTE_COLORS.yellow,
      fillStyle: 'solid',
      roughness: 0,
      roundness: { type: 3, value: 14 },
    })
    expect(n.x + NOTE_SIZE.w / 2).toBe(500)
    expect(n.y + NOTE_SIZE.h / 2).toBe(300)
    // 人が置く付箋に、意味の単位の印は付けない。
    expect('customData' in n).toBe(false)
  })

  test('the middle of the screen in board coordinates follows the scroll and the zoom', () => {
    expect(viewportCenter({ width: 1000, height: 600, scrollX: 0, scrollY: 0, zoom: { value: 1 } })).toEqual({
      x: 500,
      y: 300,
    })
    expect(viewportCenter({ width: 1000, height: 600, scrollX: -200, scrollY: 100, zoom: { value: 2 } })).toEqual({
      x: 450,
      y: 50,
    })
    // 壊れた倍率でも数を返す。
    expect(viewportCenter({ width: 100, height: 100, scrollX: 0, scrollY: 0, zoom: { value: 0 } })).toEqual({
      x: 50,
      y: 50,
    })
  })
})

describe('the agent’s writing mark and Done (W18)', () => {
  const step = (state: AgentActivity, ...agents: [number, string][]) =>
    stepActivity(
      state,
      agents.map(([clientId, name]) => ({ clientId, name })),
    )

  test('writing while an agent is seen; Done with its name when every agent seen is gone', () => {
    let s = step(IDLE, [7, '整理係'])
    expect(s).toMatchObject({ writing: ['整理係'], done: null })
    s = step(s, [7, '整理係'])
    expect(s.writing).toEqual(['整理係'])
    s = step(s)
    expect(s).toMatchObject({ writing: [], done: '整理係' })
  })

  test('no Done for an agent that was never seen, and none twice for the same finish', () => {
    expect(step(IDLE)).toBe(IDLE)
    let s = step(step(IDLE, [1, 'A']))
    expect(s.done).toBe('A')
    s = step(s)
    expect(s.done).toBe('A')
  })

  test('two agents: Done only when both have stopped; the names are not repeated', () => {
    let s = step(IDLE, [1, 'A'], [2, 'B'], [3, 'A'])
    expect(s.writing).toEqual(['A', 'B'])
    s = step(s, [2, 'B'])
    expect(s).toMatchObject({ writing: ['B'], done: null })
    s = step(s)
    expect(s.done).toBe('B')
  })

  test('a new write after Done clears Done and shows writing again', () => {
    let s = step(step(IDLE, [1, 'A']))
    expect(s.done).toBe('A')
    s = step(s, [5, 'A'])
    expect(s).toMatchObject({ writing: ['A'], done: null })
  })

  test('the same agents seen again keep the same state object (no extra drawing)', () => {
    const s = step(IDLE, [1, 'A'])
    expect(step(s, [1, 'A'])).toBe(s)
  })
})
