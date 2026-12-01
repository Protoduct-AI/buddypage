// 1文字のキーの決まり（T2b-4。D21）: 打つ所では効かない、修飾キーつきは違う、窓やメニューの中では効かない、切れる。
import { afterEach, describe, expect, test } from 'bun:test'
import { isSingleKey, isTypingTarget, setSingleKeys, singleKeysOn } from './single-keys'

afterEach(() => {
  setSingleKeys(true)
  document.body.innerHTML = ''
})

function keyOn(target: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  let seen = false
  target.addEventListener('keydown', (e) => {
    seen = isSingleKey(e as KeyboardEvent)
  })
  target.dispatchEvent(event)
  return seen
}

describe('isTypingTarget', () => {
  test('text inputs, text areas, selects and editable text are typing places; buttons, checkboxes and read-only text are not', () => {
    document.body.innerHTML = `
      <input id="text" /><input id="search" type="search" /><input id="check" type="checkbox" />
      <textarea id="area"></textarea><select id="sel"></select><button id="btn">x</button>
      <div id="edit" contenteditable="true"></div>
      <div id="ro" role="textbox" aria-readonly="true" tabindex="0">読むだけ</div>`
    const at = (id: string) => document.getElementById(id)
    for (const id of ['text', 'search', 'area', 'sel']) expect(isTypingTarget(at(id))).toBe(true)
    for (const id of ['check', 'btn', 'ro']) expect(isTypingTarget(at(id))).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
  })
})

describe('isSingleKey', () => {
  test('a plain letter on the page counts; with Ctrl, ⌘, Alt or Shift it does not; a symbol may need Shift', () => {
    expect(keyOn(document.body, { key: 'd' })).toBe(true)
    expect(keyOn(document.body, { key: 'd', ctrlKey: true })).toBe(false)
    expect(keyOn(document.body, { key: 'd', metaKey: true })).toBe(false)
    expect(keyOn(document.body, { key: 'd', altKey: true })).toBe(false)
    expect(keyOn(document.body, { key: 'D', shiftKey: true })).toBe(false)
    expect(keyOn(document.body, { key: '/', shiftKey: true })).toBe(true)
    expect(keyOn(document.body, { key: 'Enter' })).toBe(false)
  })

  test('not while typing, not during IME composition, not inside a dialog or a menu', () => {
    document.body.innerHTML = `<input id="i" /><div role="dialog"><button id="d">x</button></div>
      <div role="menu"><div role="menuitem" id="m" tabindex="-1">x</div></div>`
    expect(keyOn(document.getElementById('i') as Element, { key: 'd' })).toBe(false)
    expect(keyOn(document.body, { key: 'd', isComposing: true })).toBe(false)
    expect(keyOn(document.getElementById('d') as Element, { key: 'd' })).toBe(false)
    expect(keyOn(document.getElementById('m') as Element, { key: 'd' })).toBe(false)
  })

  test('turned off, nothing counts; the choice is remembered in this browser', () => {
    setSingleKeys(false)
    expect(singleKeysOn()).toBe(false)
    expect(keyOn(document.body, { key: 'd' })).toBe(false)
    expect(
      [...Object.keys(localStorage)].some((k) => k.endsWith(':single-keys') && localStorage.getItem(k) === 'off'),
    ).toBe(true)
    setSingleKeys(true)
    expect(keyOn(document.body, { key: 'd' })).toBe(true)
  })
})
