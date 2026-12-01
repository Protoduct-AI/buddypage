// 読むだけの欄のキーボードでの選び（T2b-4）。キーの読み方は純な関数で見る。選択が本当に動くか（Selection.modify と
// 行の配置）は happy-dom では測れないので、ブラウザーのテスト（e2e/keyboard.spec.ts）で見る。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { attachReadOnlyKeys, readMove } from '../src/readonly-keys'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())

const key = (k: string, mods: Partial<Record<'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey', boolean>> = {}) => ({
  key: k,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...mods,
})

describe('readMove', () => {
  test('arrows move by character and line; Shift selects', () => {
    expect(readMove(key('ArrowRight'), false)).toEqual({
      alter: 'move',
      direction: 'forward',
      granularity: 'character',
    })
    expect(readMove(key('ArrowLeft', { shiftKey: true }), false)).toEqual({
      alter: 'extend',
      direction: 'backward',
      granularity: 'character',
    })
    expect(readMove(key('ArrowDown', { shiftKey: true }), true)).toEqual({
      alter: 'extend',
      direction: 'forward',
      granularity: 'line',
    })
    expect(readMove(key('Home'), false)).toEqual({ alter: 'move', direction: 'backward', granularity: 'lineboundary' })
  })

  test('words: Option on a Mac, Ctrl elsewhere; document ends: ⌘+↑↓ or Ctrl+Home/End', () => {
    expect(readMove(key('ArrowRight', { altKey: true, shiftKey: true }), true)).toMatchObject({ granularity: 'word' })
    expect(readMove(key('ArrowRight', { ctrlKey: true }), false)).toMatchObject({ granularity: 'word' })
    expect(readMove(key('ArrowRight', { altKey: true }), false)).toBeNull()
    expect(readMove(key('ArrowRight', { metaKey: true }), true)).toMatchObject({ granularity: 'lineboundary' })
    expect(readMove(key('ArrowDown', { metaKey: true, shiftKey: true }), true)).toEqual({
      alter: 'extend',
      direction: 'forward',
      granularity: 'document',
    })
    expect(readMove(key('End', { ctrlKey: true }), false)).toMatchObject({ granularity: 'document' })
  })

  test('select all is ⌘A on a Mac and Ctrl+A elsewhere; other keys are left alone', () => {
    expect(readMove(key('a', { metaKey: true }), true)).toBe('all')
    expect(readMove(key('a', { ctrlKey: true }), false)).toBe('all')
    expect(readMove(key('a', { ctrlKey: true }), true)).toBeNull()
    for (const k of ['Tab', 'Escape', 'Enter', 'c', 'F10', 'PageDown']) expect(readMove(key(k), false)).toBeNull()
  })
})

describe('attachReadOnlyKeys', () => {
  const cleanup: (() => void)[] = []
  afterEach(() => {
    while (cleanup.length) cleanup.pop()?.()
    document.body.innerHTML = ''
  })

  function setup(editable: boolean) {
    const host = document.createElement('div')
    const dom = document.createElement('div')
    dom.tabIndex = 0
    dom.innerHTML = '<p>一つめ</p><p>二つめ</p>'
    host.appendChild(dom)
    document.body.appendChild(host)
    const detach = attachReadOnlyKeys({
      dom,
      host,
      isEditable: () => editable,
      readSelection: () => {},
      revealSelection: () => {},
      coordsAt: () => null,
    })
    cleanup.push(detach)
    return { host, dom, detach }
  }

  const press = (dom: HTMLElement, k: string, mods: Record<string, boolean> = {}) => {
    const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods })
    dom.dispatchEvent(event)
    return event.defaultPrevented
  }

  test('read-only: the keys are taken, select all stays inside the field, and the first arrow puts the caret at the start', () => {
    const { dom } = setup(false)
    dom.focus()
    // Mac かどうかは navigator で決まるので、どちらか一方が「全部を選ぶ」になる。
    expect([press(dom, 'a', { ctrlKey: true }), press(dom, 'a', { metaKey: true })].filter(Boolean)).toHaveLength(1)
    expect(dom.contains(document.getSelection()?.focusNode ?? null)).toBe(true)
    document.getSelection()?.removeAllRanges()
    expect(press(dom, 'ArrowRight')).toBe(true)
    const sel = document.getSelection()
    expect(sel?.rangeCount).toBe(1)
    expect(dom.contains(sel?.anchorNode ?? null)).toBe(true)
    expect(sel?.isCollapsed).toBe(true)
    expect(sel?.anchorOffset).toBe(0)
    // Tab・Esc は通す（帯へ移る・浮く帯を隠す）。
    expect(press(dom, 'Tab')).toBe(false)
    expect(press(dom, 'Escape')).toBe(false)
  })

  test('editable: nothing is taken (the editor moves its own caret)', () => {
    const { dom } = setup(true)
    expect(press(dom, 'ArrowRight')).toBe(false)
    expect(press(dom, 'ArrowDown', { shiftKey: true })).toBe(false)
  })

  test('the caret bar is placed in the host and removed on detach', () => {
    const { host, detach } = setup(false)
    expect(host.querySelector('.doc-ro-caret')).not.toBeNull()
    expect(host.querySelector('.doc-ro-caret')?.getAttribute('aria-hidden')).toBe('true')
    detach()
    expect(host.querySelector('.doc-ro-caret')).toBeNull()
  })
})
