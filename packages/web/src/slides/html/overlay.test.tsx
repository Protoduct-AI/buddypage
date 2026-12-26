// TJ-4: 覆い（overlay.tsx）のキー（4.2）を、枠と書き戻しを差し替えて見る。本物の枠は e2e/slides-adjust-real.spec.ts。
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ElBox } from '@app/content/slide/protocol'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import * as Y from 'yjs'
import { setLocale } from '@/i18n'
import type { Inplace } from './edit'
import type { SlideFrame } from './frame'
import { AdjustLayer } from './overlay'

beforeEach(() => setLocale('ja'))
afterEach(cleanup)

const SRC = '<div><h2>A</h2><p>B</p></div>'
const START = [0, 5, 14]
const box = (el: number, up: number | null, extra: Partial<ElBox> = {}): ElBox => ({
  el,
  n: 1,
  up,
  inside: [],
  x: 100,
  y: 100 + el * 50,
  w: 400,
  h: 40,
  lw: 400,
  lh: 40,
  d: 'block',
  sx: 1,
  sy: 1,
  tr: [0, 0],
  pos: 'static',
  z: null,
  pf: 'col',
  fs: 16,
  c: 'rgb(0, 0, 0)',
  bg: null,
  txt: el > 0,
  anch: false,
  ...extra,
})
const ITEMS = [box(0, null, { inside: [1, 2], h: 200 }), box(1, 0), box(2, 0)]

function setup(h2 = 'h2') {
  const doc = new Y.Doc()
  const ytext = doc.getText('html')
  ytext.insert(0, SRC)
  const preview = mock((_el: number | null, _set?: unknown) => true)
  const fr = { preview, hit: mock(() => {}), textStart: mock(() => true) } as unknown as SlideFrame
  const writeTag = mock((_seq: number, _el: number, _c: unknown) => ({ ok: true as const, pieces: 1 }))
  const ip = {
    tags: () => ({
      seq: 1,
      tags: [
        { name: 'div', text: 'A B' },
        { name: h2, text: 'A' },
        { name: 'p', text: 'B' },
      ],
    }),
    tagStart: (_seq: number, el: number) => START[el] ?? null,
    writeTag,
    hold: mock(() => {}),
  } as unknown as Inplace
  const onStartText = mock((_el: number) => {})
  const onEscape = mock(() => {})
  render(
    <AdjustLayer
      items={ITEMS}
      seq={1}
      scale={1}
      editing={false}
      others={false}
      rejected={null}
      ytext={ytext}
      layerRef={createRef()}
      frame={() => fr}
      inplace={() => ip}
      hits={{ current: null }}
      onStartText={onStartText}
      onEscape={onEscape}
      onDismiss={() => {}}
    />,
  )
  const layer = screen.getByTestId('slide-adjust')
  layer.focus()
  return { layer, preview, writeTag, onStartText, onEscape, hit: fr.hit as ReturnType<typeof mock> }
}
const name = () => screen.getByTestId('slide-adjust-name').textContent
const key = (el: HTMLElement, k: string, o: Partial<KeyboardEventInit> = {}) =>
  act(() => {
    fireEvent.keyDown(el, { key: k, ...o })
  })

describe('AdjustLayer keys', () => {
  test('Tab / Shift+Tab walk the elements; Shift+Enter goes up; Enter on a box goes to its first child; Enter on text edits', async () => {
    const s = setup()
    await key(s.layer, 'Tab')
    expect(name()).toBe('箱「A B」')
    expect(screen.getByTestId('slide-adjust-say').textContent).toBe(
      '箱「A B」を選びました。X 100、Y 100、幅 400、高さ 200',
    )
    await key(s.layer, 'Tab')
    expect(name()).toBe('見出し「A」')
    await key(s.layer, 'Tab', { shiftKey: true })
    expect(name()).toBe('箱「A B」')
    await key(s.layer, 'Enter')
    expect(name()).toBe('見出し「A」')
    await key(s.layer, 'Enter', { shiftKey: true })
    expect(name()).toBe('箱「A B」')
    await key(s.layer, 'Tab')
    await key(s.layer, 'Enter')
    expect(s.onStartText).toHaveBeenCalledWith(1)
  })

  test('arrows preview at once and write once after the keys go quiet (300ms); Alt+arrow changes the width', async () => {
    const s = setup()
    await key(s.layer, 'Tab')
    await key(s.layer, 'ArrowRight', { shiftKey: true })
    await key(s.layer, 'ArrowDown')
    expect(s.preview).toHaveBeenCalled()
    expect(s.writeTag).not.toHaveBeenCalled()
    await act(() => new Promise((r) => setTimeout(r, 400)))
    expect(s.writeTag).toHaveBeenCalledTimes(1)
    expect(s.writeTag.mock.calls[0]?.[2]).toEqual({ style: { translate: '10px 1px' } })
    await key(s.layer, 'ArrowRight', { altKey: true })
    await act(() => new Promise((r) => setTimeout(r, 400)))
    expect(s.writeTag).toHaveBeenCalledTimes(2)
    const style = (s.writeTag.mock.calls[1]?.[2] as { style: Record<string, string> } | undefined)?.style ?? {}
    expect(style.width).toBe('401px')
    expect(style['box-sizing']).toBe('border-box')
  })

  test('a chart (bp-chart) is resized through its w attribute, not style', async () => {
    const s = setup('bp-chart')
    await key(s.layer, 'Tab')
    await key(s.layer, 'Tab')
    await key(s.layer, 'ArrowRight', { altKey: true })
    await act(() => new Promise((r) => setTimeout(r, 400)))
    expect(s.writeTag.mock.calls[0]?.[2]).toEqual({ style: {}, attrs: { w: '401' } })
  })

  test('pressing inside the selected box without dragging asks the frame what is under the pointer', async () => {
    const s = setup()
    await key(s.layer, 'Tab')
    s.hit.mockClear()
    await act(() => {
      fireEvent.pointerDown(s.layer, { button: 0, clientX: 150, clientY: 160, pointerId: 1 })
      fireEvent.pointerUp(s.layer, { button: 0, clientX: 150, clientY: 160, pointerId: 1 })
    })
    expect(s.hit).toHaveBeenCalledTimes(1)
    expect((s.hit.mock.calls[0] as unknown[]).slice(1)).toEqual([150, 160])
  })

  test('Esc clears the selection, then leaves the layer', async () => {
    const s = setup()
    await key(s.layer, 'Tab')
    await key(s.layer, 'Escape')
    expect(screen.queryByTestId('slide-adjust-box')).toBeNull()
    expect(s.onEscape).not.toHaveBeenCalled()
    await key(s.layer, 'Escape')
    expect(s.onEscape).toHaveBeenCalled()
  })
})
