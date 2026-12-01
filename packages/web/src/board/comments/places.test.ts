// T3b-1: ボードのコメントの位置の計算（ピンの場所、押した所の要素、写し）。
import { describe, expect, test } from 'bun:test'
import {
  QUOTE_MAX,
  type SceneElementLike,
  anchorFor,
  elementQuote,
  hitElement,
  liveElements,
  placesOf,
  sceneToView,
  viewToScene,
} from './places'

const el = (id: string, fields: Partial<SceneElementLike> = {}): SceneElementLike => ({
  id,
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  ...fields,
})

describe('placesOf', () => {
  const elements = liveElements([el('a', { x: 10, y: 20 }), el('gone', { isDeleted: true })])
  test('element pins sit at the top right corner; points at the point; deleted or odd anchors have no pin', () => {
    const { live, pins, all } = placesOf(
      [
        { id: 't1', anchor: { board: 1, element: 'a' }, status: 'open' },
        { id: 't2', anchor: { board: 1, point: { x: -5, y: 7 } }, status: 'open' },
        { id: 't3', anchor: { board: 1, element: 'gone' }, status: 'open' },
        { id: 't4', anchor: { old: true }, status: 'open' },
        { id: 't5', anchor: null, status: 'open' },
        { id: 't6', anchor: { board: 1, element: 'a' }, status: 'resolved' },
      ],
      elements,
    )
    expect(pins).toEqual([
      { id: 't1', x: 110, y: 20, element: 'a' },
      { id: 't2', x: -5, y: 7, element: null },
    ])
    // 解決済みもピンは出さないが、場所はある（欄の「ボードで見る」）。
    expect([...live].sort()).toEqual(['t1', 't2', 't6'])
    expect(all.get('t6')).toEqual({ id: 't6', x: 110, y: 20, element: 'a' })
  })
})

describe('hitElement', () => {
  const frame = el('f', { type: 'frame', x: 0, y: 0, width: 500, height: 500, name: '課題' })
  const box = el('box', { x: 50, y: 50, boundElements: [{ id: 'txt', type: 'text' }] })
  const text = el('txt', { type: 'text', x: 60, y: 60, width: 40, height: 20, text: '付箋の文字', containerId: 'box' })
  const top = el('top', { x: 60, y: 60, width: 10, height: 10 })
  const elements = [frame, box, text]
  test('the front element wins; a text inside a box means the box; a frame only when nothing else is there', () => {
    expect(hitElement(elements, { x: 70, y: 70 })?.id).toBe('box')
    expect(hitElement([...elements, top], { x: 65, y: 65 })?.id).toBe('top')
    expect(hitElement(elements, { x: 300, y: 300 })?.id).toBe('f')
    expect(hitElement(elements, { x: 900, y: 900 })).toBeNull()
    expect(hitElement([el('x', { isDeleted: true })], { x: 1, y: 1 })).toBeNull()
  })

  test('the quote is the element text: a box gives its text, a frame its name; long text is cut', () => {
    const map = liveElements(elements)
    expect(elementQuote(box, map)).toBe('付箋の文字')
    expect(elementQuote(frame, map)).toBe('課題')
    expect(elementQuote(el('plain'), map)).toBe('')
    const long = elementQuote(el('t', { type: 'text', text: 'あ'.repeat(500) }), map)
    expect(long.length).toBe(QUOTE_MAX + 1)
  })
})

test('scene and view coordinates go both ways; anchors for an element or a point', () => {
  const view = { scrollX: 100, scrollY: -50, zoom: { value: 2 } }
  expect(sceneToView({ x: 10, y: 20 }, view)).toEqual({ x: 220, y: -60 })
  expect(viewToScene({ x: 220, y: -60 }, view)).toEqual({ x: 10, y: 20 })
  expect(anchorFor(el('a'), { x: 1, y: 2 })).toEqual({ board: 1, element: 'a' })
  expect(anchorFor(null, { x: 1.23456, y: 2 })).toEqual({ board: 1, point: { x: 1.23, y: 2 } })
})
