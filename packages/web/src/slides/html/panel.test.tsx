// TJ-4: 調整の板（panel.tsx）。ぱんくず・数字の欄・揃え・一覧・できない時の文を、枠なしで見る。
// 覆いとの組み合わせ（選ぶ・動かす・書き戻し）は e2e/slides-adjust-real.spec.ts。
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ElBox } from '@app/content/slide/protocol'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { setLocale } from '@/i18n'
import type { Rect } from './adjust'
import { AdjustPanel, type AdjustPanelProps } from './panel'

beforeEach(() => setLocale('ja'))
afterEach(cleanup)

const box = (el: number, up: number | null, extra: Partial<ElBox> = {}): ElBox => ({
  el,
  n: 1,
  up,
  inside: [],
  x: 100,
  y: 50,
  w: 300,
  h: 200,
  lw: 300,
  lh: 200,
  d: 'block',
  sx: 1,
  sy: 1,
  tr: null,
  pos: 'static',
  z: null,
  pf: 'col',
  fs: 16,
  c: 'rgb(0, 0, 0)',
  bg: null,
  txt: false,
  anch: false,
  ...extra,
})
const ITEMS = [box(0, null), box(1, 0), box(2, 1, { txt: true })]
const NAMES = ['箱', 'カード', '見出し「A」']
const RECT: Rect = { x: 100, y: 50, w: 300, h: 200 }

function props(over: Partial<AdjustPanelProps> = {}): AdjustPanelProps {
  return {
    items: ITEMS,
    selectable: ITEMS,
    box: ITEMS[2] ?? null,
    rect: RECT,
    nameOf: (el) => NAMES[el] ?? '',
    cannot: null,
    notice: null,
    onSelect: mock(() => {}),
    onField: mock(() => {}),
    onAlign: mock(() => {}),
    onEditText: mock(() => {}),
    ...over,
  }
}

function panel(over: Partial<AdjustPanelProps> = {}) {
  const p = props(over)
  render(<AdjustPanel {...p} />)
  return p
}

describe('AdjustPanel', () => {
  test('breadcrumbs: スライド › ancestors › current; pressing an ancestor selects it, スライド clears', () => {
    const p = panel()
    const nav = screen.getByRole('navigation', { name: '要素の場所' })
    const buttons = within(nav).getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['スライド', '箱', 'カード'])
    expect(screen.getByTestId('slide-adjust-current').textContent).toBe('見出し「A」')
    fireEvent.click(buttons[2] as HTMLElement)
    expect(p.onSelect).toHaveBeenCalledWith(1)
    fireEvent.click(buttons[0] as HTMLElement)
    expect(p.onSelect).toHaveBeenCalledWith(null)
  })

  test('number fields are folded away by default (dragging is the main way); they stay as the non-drag way', () => {
    panel()
    const fold = screen.getByTestId('slide-adjust-numbers') as HTMLDetailsElement
    expect(fold.tagName).toBe('DETAILS')
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')?.textContent).toBe('位置と大きさを数字で')
    expect(fold.contains(screen.getByTestId('slide-adjust-x'))).toBe(true)
  })

  test('number fields write once on Enter (not when unchanged) and reset bad input', () => {
    const p = panel()
    const x = screen.getByTestId('slide-adjust-x') as HTMLInputElement
    expect(x.value).toBe('100')
    fireEvent.keyDown(x, { key: 'Enter' })
    expect(p.onField).not.toHaveBeenCalled()
    fireEvent.change(x, { target: { value: '140' } })
    fireEvent.keyDown(x, { key: 'Enter' })
    expect(p.onField).toHaveBeenCalledWith('x', 140)
    const w = screen.getByTestId('slide-adjust-w') as HTMLInputElement
    fireEvent.change(w, { target: { value: '' } })
    fireEvent.blur(w)
    expect(w.value).toBe('300')
    expect(p.onField).toHaveBeenCalledTimes(1)
  })

  test('align buttons pass a target that aligns to the slide', () => {
    const p = panel()
    fireEvent.click(screen.getByTestId('slide-adjust-align-right'))
    const fn = (p.onAlign as ReturnType<typeof mock>).mock.calls[0]?.[0] as (r: Rect) => Rect
    expect(fn(RECT)).toEqual({ x: 980, y: 50, w: 300, h: 200 })
    expect(screen.getByRole('button', { name: '右に揃える' })).toBeTruthy()
  })

  test('text elements get 「文字を直す」; the list shows every selectable element, the current one marked', () => {
    const p = panel()
    fireEvent.click(screen.getByTestId('slide-adjust-edit-text'))
    expect(p.onEditText).toHaveBeenCalled()
    const list = screen.getByTestId('slide-adjust-list')
    const rows = within(list).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual(NAMES)
    expect(rows[2]?.getAttribute('aria-current')).toBe('true')
    fireEvent.click(rows[0] as HTMLElement)
    expect(p.onSelect).toHaveBeenCalledWith(0)
  })

  test('cannot: the reason shows and the fields and align buttons are off; nothing selected: the hint shows', () => {
    panel({ cannot: 'kind' })
    expect(screen.getByTestId('slide-adjust-panel-cannot')).toBeTruthy()
    expect((screen.getByTestId('slide-adjust-x') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByTestId('slide-adjust-align-left') as HTMLButtonElement).closest('fieldset')?.disabled).toBe(
      true,
    )
    cleanup()
    panel({ box: null, rect: null })
    expect(screen.queryByTestId('slide-adjust-current')).toBeNull()
    expect((screen.getByTestId('slide-adjust-y') as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByTestId('slide-adjust-edit-text')).toBeNull()
  })

  test('number fields keep the same node and focus when the value changes (written or redrawn)', () => {
    const p = props()
    const { rerender } = render(<AdjustPanel {...p} />)
    const x = screen.getByTestId('slide-adjust-x') as HTMLInputElement
    x.focus()
    fireEvent.focus(x)
    fireEvent.change(x, { target: { value: '14' } })
    rerender(<AdjustPanel {...p} rect={{ ...RECT, x: 120 }} />)
    const again = screen.getByTestId('slide-adjust-x') as HTMLInputElement
    expect(again).toBe(x)
    expect(document.activeElement).toBe(x)
    // 打っている途中の値は消さない。
    expect(again.value).toBe('14')
    // 焦点が無い欄は、今の値に合わせる。
    const y = screen.getByTestId('slide-adjust-y') as HTMLInputElement
    rerender(<AdjustPanel {...p} rect={{ ...RECT, x: 120, y: 70 }} />)
    expect(y.value).toBe('70')
  })

  test('after Enter the field shows the value that came back (clamped), and leaving it does not write again', () => {
    const p = props()
    const { rerender } = render(<AdjustPanel {...p} />)
    const w = screen.getByTestId('slide-adjust-w') as HTMLInputElement
    w.focus()
    fireEvent.focus(w)
    fireEvent.change(w, { target: { value: '1' } })
    fireEvent.keyDown(w, { key: 'Enter' })
    expect(p.onField).toHaveBeenCalledTimes(1)
    rerender(<AdjustPanel {...p} rect={{ ...RECT, w: 4 }} />)
    expect(w.value).toBe('4')
    expect(document.activeElement).toBe(w)
    fireEvent.blur(w)
    expect(p.onField).toHaveBeenCalledTimes(1)
  })

  test('breadcrumbs: an ancestor that cannot be selected is text only', () => {
    panel({ selectable: [ITEMS[1] as ElBox, ITEMS[2] as ElBox] })
    const nav = screen.getByRole('navigation', { name: '要素の場所' })
    expect(
      within(nav)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['スライド', 'カード'])
    expect(nav.textContent).toContain('箱')
  })

  test('anch elements get the warning', () => {
    panel({ box: box(2, 1, { anch: true }) })
    expect(screen.getByTestId('slide-adjust-anch')).toBeTruthy()
  })
})
