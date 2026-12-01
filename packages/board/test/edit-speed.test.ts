// T3a-3 で直した、追加と直しの計算の速さ（部屋が止まる長さにしない）。直したのは3か所: 空き探し（findFreeSpot）の索引、
// 動かした後の重なりの確かめ（checkLayout を全部に回さない）、仲間を集める所（familyIds）の索引。
// どれも答えを変えない直しなので、前の作り（全部と比べる）と、でたらめなボードで同じ答えになることを確かめる。
import { describe, expect, test } from 'bun:test'
import { checkLayout, intersects, overlapsWith } from '../src/check'
import { type Box, outerBox, seededRng } from '../src/elements'
import { findFreeSpot, planEdit } from '../src/edit'
import { layoutBoard, SIZES } from '../src/layout'
import { semOf } from '../src/rules'
import type { BoardElement } from '../src/types'

const EPS = 0.01

/** 前の作り（T3a-1）の空き探し。全部の外枠と比べる。 */
function naiveFreeSpot(live: readonly BoardElement[], w: number, h: number, top: number) {
  if (live.length === 0) return { x: 0, y: top }
  const obstacles = live.map(outerBox)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const o of obstacles) {
    minX = Math.min(minX, o.x)
    minY = Math.min(minY, o.y)
    maxX = Math.max(maxX, o.x + o.w)
    maxY = Math.max(maxY, o.y + o.h)
  }
  const bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
  const limitRight = Math.max(bounds.x + bounds.w, bounds.x + SIZES.maxRowWidth)
  const candidates: { x: number; y: number }[] = []
  for (const o of obstacles) {
    candidates.push({ x: o.x + o.w + SIZES.gapX, y: o.y + top })
    candidates.push({ x: o.x, y: o.y + o.h + SIZES.gapY + top })
    candidates.push({ x: bounds.x, y: o.y + o.h + SIZES.gapY + top })
  }
  candidates.sort((p, q) => (Math.abs(p.y - q.y) > EPS ? p.y - q.y : p.x - q.x))
  const m = SIZES.gapX - EPS
  for (const c of candidates) {
    if (c.x < bounds.x - EPS || c.x + w > limitRight + EPS) continue
    const box: Box = { x: c.x - m, y: c.y - top - m, w: w + 2 * m, h: h + top + 2 * m }
    if (!obstacles.some((o) => intersects(box, o))) return c
  }
  return { x: bounds.x, y: bounds.y + bounds.h + SIZES.gapY + top }
}

/** でたらめな箱（大きなもの、負の座標、方眼の境に掛かるものも）。 */
function randomBoxes(seed: number, n: number): BoardElement[] {
  const rng = seededRng(seed)
  const r = (k: number) => (rng.int() >>> 0) % k
  return Array.from({ length: n }, (_, i) => {
    const big = r(20) === 0
    return {
      id: `r${i}`,
      type: 'rectangle',
      x: r(6000) - 3000 + (r(2) ? 0.5 : 0),
      y: r(6000) - 3000,
      width: big ? 2000 + r(40000) : 20 + r(400),
      height: big ? 2000 + r(40000) : 20 + r(300),
      angle: 0,
      isDeleted: false,
    } as unknown as BoardElement
  })
}

describe('答えを変えない', () => {
  test('空き探しは、前の作り（全部と比べる）と同じ場所を返す（でたらめなボード 300 通り）', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const els = randomBoxes(seed, 5 + (seed % 120))
      for (const [w, h, top] of [
        [176, 96, 0],
        [560, 40, 28],
        [30, 30, 0],
        [3000, 200, 28],
      ] as const) {
        expect([seed, w, findFreeSpot(els, w, h, top)]).toEqual([seed, w, naiveFreeSpot(els, w, h, top)])
      }
    }
  })

  test('動かした後の重なりは、全部の検査（checkLayout）の、動かした要素を含む組と同じ', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const els = randomBoxes(seed, 40 + (seed % 60))
      const ids = new Set(els.filter((_, i) => i % 7 === seed % 7).map((e) => e.id))
      const key = (p: { ids: string[] }) => [...p.ids].sort().join('|')
      const want = checkLayout(els)
        .filter((p) => p.kind === 'overlap' && p.ids.some((i) => ids.has(i)) && !p.ids.every((i) => ids.has(i)))
        .map(key)
        .sort()
      expect([seed, overlapsWith(els, ids).map(key).sort()]).toEqual([seed, want])
    }
  })

  test('照らす要素（仲間）は、前の作り（全部をたどる）と同じ組', () => {
    const board = layoutBoard(
      {
        units: [
          { type: 'section', id: 's1', title: 'S', notes: ['a', 'b', 'c'] },
          { type: 'flow', id: 'f1', steps: [{ text: 'x', label: 'L' }, 'y', 'z'] },
          {
            type: 'timeline',
            id: 't1',
            items: [
              { date: '1', title: 'A', owner: 'o' },
              { date: '2', title: 'B' },
            ],
          },
          { type: 'note', id: 'n1', text: 'solo' },
        ],
      },
      { rng: seededRng(3), now: 1 },
    ).elements
    const els = new Map(board.map((e) => [e.id, e]))
    // 前の作り
    const naive = (roots: BoardElement[], wholeUnit: boolean) => {
      const ids = new Set<string>()
      const add = (e: BoardElement) => {
        if (ids.has(e.id) || e.isDeleted) return
        ids.add(e.id)
        for (const x of els.values()) {
          if (ids.has(x.id) || x.isDeleted) continue
          if (x.containerId === e.id || (e.type === 'frame' && x.frameId === e.id) || semOf(x)?.box === e.id) add(x)
        }
        if (e.type === 'text' && typeof e.containerId === 'string') {
          const c = els.get(e.containerId)
          if (c) add(c)
        }
        if (wholeUnit) {
          const s = semOf(e)
          if (s && (s.kind.startsWith('flow-') || s.kind.startsWith('tl-') || s.kind === 'unit-title'))
            for (const x of els.values()) if (semOf(x)?.unit === s.unit) add(x)
        }
      }
      for (const r of roots) add(r)
      return ids
    }
    let checked = 0
    for (const e of board) {
      for (const op of ['move', 'delete'] as const) {
        const plan = planEdit(board, [op === 'move' ? { op, id: e.id, x: 9000, y: 9000 } : { op, id: e.id }], {
          rng: seededRng(4),
          now: 2,
        })
        expect([e.id, op, new Set(plan.touched)]).toEqual([e.id, op, naive([e], op === 'move')])
        checked++
      }
    }
    expect(checked).toBeGreaterThan(40)
  })
})

describe('速さ（部屋を長く止めない）', () => {
  // 要素 4,040 のボード（セクション 40、付箋 2,000）。直す前は、100 個の単独の付箋で 12.7 秒、100 個の move で 22 秒だった
  // （bun、手元）。上限は、直した後の値（0.4 秒、0.8 秒）に大きく余裕を持たせた。
  const all: BoardElement[] = []
  const unitIds: string[] = []
  for (let b = 0; b < 4; b++) {
    const units = Array.from({ length: 10 }, (_, i) => ({
      type: 'section' as const,
      title: `S${b}-${i}`,
      notes: Array.from({ length: 50 }, (_, j) => `n${i}-${j}`),
    }))
    const r = layoutBoard({ units }, { rng: seededRng(10 + b), now: 1, existing: all, origin: { x: 0, y: b * 4000 } })
    all.push(...r.elements)
    unitIds.push(...r.units.map((u) => u.unitId))
  }
  const time = (ops: unknown[]) => {
    const t0 = performance.now()
    planEdit(all, ops, { rng: seededRng(5), now: 2 })
    return performance.now() - t0
  }

  test('100 個の単独の付箋（空き探し）が 4 秒より短い', () => {
    expect(all.length).toBe(4040)
    expect(time(Array.from({ length: 100 }, (_, i) => ({ op: 'add_note', text: `x${i}` })))).toBeLessThan(4000)
  })

  test('100 個の move（セクションごと）が 4 秒より短い', () => {
    expect(
      time(Array.from({ length: 100 }, (_, i) => ({ op: 'move', id: unitIds[i % 40], x: 10 * i, y: 5 }))),
    ).toBeLessThan(4000)
  })
})
