// 手元で直している要素の見分け（scene-state.ts）。Excalidraw 0.18.1 の appState の名前で。
import { describe, expect, test } from 'bun:test'
import type { SceneElement } from './binding'
import { busyIds, isInteracting } from './scene-state'

const el = (id: string, extra: Partial<SceneElement> = {}): SceneElement => ({
  id,
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 1,
  height: 1,
  index: 'a0',
  isDeleted: false,
  version: 1,
  versionNonce: 1,
  ...extra,
})
const scene = [
  el('box', { boundElements: [{ id: 'label', type: 'text' }] }),
  el('label', { type: 'text', containerId: 'box' }),
  el('frame', { type: 'frame' }),
  el('inFrame', { frameId: 'frame' }),
  el('other'),
]

describe('busyIds', () => {
  test('the text being typed and its box are busy (the box does not move under the editor)', () => {
    expect([...busyIds({ editingTextElement: { id: 'label', containerId: 'box' } }, scene)].sort()).toEqual([
      'box',
      'label',
    ])
  })
  test('dragging the selection: the selected element, its text and what is in a selected frame', () => {
    const busy = busyIds(
      { selectedElementsAreBeingDragged: true, selectedElementIds: { box: true, frame: true } },
      scene,
    )
    expect([...busy].sort()).toEqual(['box', 'frame', 'inFrame', 'label'])
  })
  test('a new element being drawn, a box being resized, points of a line being moved', () => {
    expect([...busyIds({ newElement: { id: 'n' } }, scene)]).toEqual(['n'])
    expect([...busyIds({ resizingElement: { id: 'box' } }, scene)].sort()).toEqual(['box', 'label'])
    expect([...busyIds({ selectedLinearElement: { isDragging: true, elementId: 'l' } }, scene)]).toEqual(['l'])
    expect([...busyIds({ editingLinearElement: { elementId: 'l2' } }, scene)]).toEqual(['l2'])
  })
  test('nothing is busy when only selected (not dragging)', () => {
    expect(busyIds({ selectedElementIds: { box: true } }, scene).size).toBe(0)
  })
})

describe('isInteracting (R14 A: writes are spaced out while this is true)', () => {
  test.each([
    [{ selectedElementsAreBeingDragged: true }, true],
    [{ isResizing: true }, true],
    [{ isRotating: true }, true],
    [{ newElement: { id: 'n' } }, true],
    [{ multiElement: { id: 'm' } }, true],
    [{ editingTextElement: { id: 't' } }, true],
    [{ selectedLinearElement: { isDragging: true } }, true],
    [{ selectedLinearElement: { isDragging: false } }, false],
    [{ selectedElementIds: { a: true } }, false],
  ])('%j → %p', (state, expected) => {
    expect(isInteracting(state)).toBe(expected)
  })
})
