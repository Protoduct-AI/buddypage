// TJ-5: 覆いの「その2」（色・文字の大きさ・順・複製・消す・指定を消す・代わりの文字・グラフの数字）を、本物の書き戻し
// （edit.ts の createInplace）で見る。枠だけを差し替える。本物の枠は e2e/slides-adjust-more.spec.ts。
//
// 足すテスト（10.2 の TJ-5）: 流れの中の要素を選んで、どの操作をしても、ソースに `position: absolute` が増えない。
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { ElBox } from '@app/content/slide/protocol'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import * as Y from 'yjs'
import { setLocale } from '@/i18n'
import { createInplace } from './edit'
import type { SlideFrame } from './frame'
import { AdjustLayer, type HtmlAdder } from './overlay'

beforeEach(() => setLocale('ja'))
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

// 0 div（流れの中の入れ物） 1 h2 2 p 3 img 4 bp-chart 5 div（もとから absolute の印。数が増えないことを見る）
const SRC =
  '<div style="background-color: #ffffff"><h2>A</h2><p style="color: #112233">B</p><img src="x.png" alt="pic">' +
  '<bp-chart w="400" h="300">\nbar\nA,1\n</bp-chart></div><div style="position: absolute; left: 0px; top: 0px">Z</div>'

const box = (el: number, up: number | null, extra: Partial<ElBox> = {}): ElBox => ({
  el,
  n: 1,
  up,
  inside: [],
  // 子は同じ所に重ねる（順の相手になる）。
  x: 100,
  y: 100,
  w: 400,
  h: 100,
  lw: 400,
  lh: 100,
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
  txt: el === 1 || el === 2,
  anch: false,
  ...extra,
})
const ITEMS = [
  box(0, null, { inside: [1, 2, 3, 4], x: 0, y: 0, w: 1280, h: 600, txt: false }),
  box(1, 0),
  box(2, 0),
  box(3, 0),
  box(4, 0),
  box(5, null, { pos: 'absolute', x: 0, y: 0, w: 20, h: 20, txt: true }),
]

const absCount = (s: string) => s.match(/position\s*:\s*absolute/g)?.length ?? 0

function setup(items: ElBox[] = ITEMS) {
  const doc = new Y.Doc()
  const ytext = doc.getText('html')
  ytext.insert(0, SRC)
  const ip = createInplace(ytext, { rerender: () => {}, rejected: () => {}, others: () => {} })
  ip.annotate(1)
  const fr = {
    preview: mock(() => true),
    hit: mock(() => {}),
    textStart: mock(() => true),
  } as unknown as SlideFrame
  const host = document.createElement('div')
  document.body.append(host)
  let adder: HtmlAdder | null = null
  const props = {
    items,
    seq: 1,
    scale: 1,
    editing: false,
    others: false,
    rejected: null,
    ytext,
    layerRef: createRef<HTMLDivElement>(),
    frame: () => fr,
    inplace: () => ip,
    hits: { current: null },
    panelHost: host,
    colors: { bg: '#ffffff', text: '#111111', muted: '#666666', accent: '#2255ff', onAccent: '#ffffff' },
    onAdder: (a: HtmlAdder | null) => {
      adder = a
    },
    onStartText: () => {},
    onEscape: () => {},
    onDismiss: () => {},
  }
  const view = render(<AdjustLayer {...props} />)
  const layer = screen.getByTestId('slide-adjust')
  layer.focus()
  let seq = 1
  /** 書いた後の描き直し（本物では枠が次の描きの箱を返す。ここでは箱は同じまま）。 */
  const redraw = () =>
    act(() => {
      seq += 1
      ip.annotate(seq)
      view.rerender(<AdjustLayer {...props} seq={seq} />)
    })
  return { ytext, ip, layer, view, props, redraw, adder: () => adder }
}

const key = (el: HTMLElement, k: string, o: Partial<KeyboardEventInit> = {}) =>
  act(() => {
    fireEvent.keyDown(el, { key: k, ...o })
  })
/** Tab で `el` まで選ぶ（印の順）。 */
async function pick(layer: HTMLElement, el: number) {
  for (let i = 0; i <= el; i += 1) await key(layer, 'Tab')
  expect(screen.getByTestId('slide-adjust-box')).toBeTruthy()
}
const click = (id: string) =>
  act(() => {
    fireEvent.click(screen.getByTestId(id))
  })
async function typeIn(id: string, value: string, o: Partial<KeyboardEventInit> = {}) {
  const input = screen.getByTestId(id) as HTMLInputElement
  await act(() => {
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value } })
    fireEvent.keyDown(input, { key: 'Enter', ...o })
  })
}
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)))

/** 流れの中の要素（印 `el`）を選んで、操作を1つする。 */
type Op = { name: string; el: number; run: (s: ReturnType<typeof setup>) => Promise<unknown> }
const OPS: Op[] = [
  { name: 'テーマの色', el: 2, run: () => click('slide-adjust-swatch-color-accent') },
  { name: '地の色の番号', el: 2, run: () => typeIn('slide-adjust-hex-background-color', '#abcdef') },
  { name: '線の色', el: 1, run: () => click('slide-adjust-swatch-border-color-text') },
  { name: '文字の大きさ', el: 1, run: () => typeIn('slide-adjust-font-size', '40') },
  { name: '前へ', el: 1, run: () => click('slide-adjust-order-forward') },
  { name: '一番前', el: 1, run: () => click('slide-adjust-order-front') },
  { name: '後ろへ', el: 2, run: () => click('slide-adjust-order-backward') },
  { name: '一番後ろ', el: 2, run: () => click('slide-adjust-order-back') },
  { name: 'Ctrl+]', el: 1, run: (s) => key(s.layer, ']', { ctrlKey: true }) },
  { name: 'Ctrl+[', el: 2, run: (s) => key(s.layer, '[', { ctrlKey: true }) },
  { name: '複製', el: 2, run: () => click('slide-adjust-duplicate') },
  { name: 'Ctrl+D', el: 1, run: (s) => key(s.layer, 'd', { ctrlKey: true }) },
  { name: '消す', el: 2, run: () => click('slide-adjust-remove') },
  { name: 'Delete', el: 1, run: (s) => key(s.layer, 'Delete') },
  { name: '色の指定を消す', el: 2, run: () => click('slide-adjust-clear-look') },
  { name: '代わりの文字', el: 3, run: () => typeIn('slide-adjust-alt', 'a "photo"', { ctrlKey: true }) },
  {
    name: 'グラフの数字',
    el: 4,
    run: async () => {
      await act(() => {
        fireEvent.change(screen.getByTestId('slide-adjust-chart-text'), { target: { value: 'bar\nA,5\nB,6' } })
      })
      await click('slide-adjust-chart-write')
    },
  },
  {
    name: '矢印で動かす',
    el: 2,
    run: async (s) => {
      await key(s.layer, 'ArrowRight', { shiftKey: true })
      await wait(400)
    },
  },
  {
    name: 'Alt+矢印で大きさ',
    el: 0,
    run: async (s) => {
      await key(s.layer, 'ArrowRight', { altKey: true })
      await key(s.layer, 'ArrowDown', { altKey: true })
      await wait(400)
    },
  },
  {
    name: '数字の欄で位置',
    el: 2,
    run: async () => {
      const x = document.querySelectorAll<HTMLInputElement>('.slide-adjust-input')[0]
      if (!x) throw new Error('no x field')
      await act(() => {
        fireEvent.focus(x)
        fireEvent.change(x, { target: { value: '150' } })
        fireEvent.keyDown(x, { key: 'Enter' })
      })
    },
  },
]

describe('流れの中の要素に、どの操作をしても position: absolute を書かない（TJ-5）', () => {
  for (const op of OPS) {
    test(op.name, async () => {
      const s = setup()
      const before = s.ytext.toString()
      expect(absCount(before)).toBe(1)
      await pick(s.layer, op.el)
      await op.run(s)
      const after = s.ytext.toString()
      expect(after).not.toBe(before)
      expect(absCount(after)).toBe(1)
    })
  }

  test('続けて全部の操作をしても増えない（同じ要素の上で）', async () => {
    const s = setup()
    await pick(s.layer, 1)
    for (const id of [
      'slide-adjust-swatch-color-accent',
      'slide-adjust-swatch-background-color-bg',
      'slide-adjust-order-front',
      'slide-adjust-order-back',
      'slide-adjust-clear-order',
      'slide-adjust-clear-look',
    ]) {
      await click(id)
      await s.redraw()
      expect(absCount(s.ytext.toString())).toBe(1)
    }
    await typeIn('slide-adjust-font-size', '30')
    await key(s.layer, 'ArrowDown')
    await wait(400)
    expect(absCount(s.ytext.toString())).toBe(1)
    // 順を消すと relative も消え、色の指定を消すと色も消える（absolute はどこにも書かない）。
    expect(s.ytext.toString()).toContain('<h2 style="font-size: 30px; translate: 0px 1px;">A</h2>')
  })
})

describe('その2の板', () => {
  test('色はテーマの5色を先に並べ、押すと var(--bp-…) を書く。取り消しは1歩', async () => {
    const s = setup()
    await pick(s.layer, 2)
    const swatches = screen.getAllByTestId(/^slide-adjust-swatch-color-/)
    expect(swatches.map((b) => b.dataset.testid)).toEqual([
      'slide-adjust-swatch-color-bg',
      'slide-adjust-swatch-color-text',
      'slide-adjust-swatch-color-muted',
      'slide-adjust-swatch-color-accent',
      'slide-adjust-swatch-color-on-accent',
    ])
    await click('slide-adjust-swatch-color-muted')
    expect(s.ytext.toString()).toContain('<p style="color: var(--bp-muted);">B</p>')
    s.ip.undo()
    expect(s.ytext.toString()).toBe(SRC)
  })

  test('読めない色の番号は書かず、知らせる', async () => {
    const s = setup()
    await pick(s.layer, 2)
    await typeIn('slide-adjust-hex-color', 'red')
    expect(s.ytext.toString()).toBe(SRC)
    // 欄は今の値（無い時は空）に戻す。
    expect((screen.getByTestId('slide-adjust-hex-color') as HTMLInputElement).value).toBe('#112233')
  })

  test('0 より下の順を書くと知らせが出て、選びはその要素のまま。取り消しで戻る', async () => {
    const s = setup()
    await pick(s.layer, 2)
    await click('slide-adjust-order-back')
    expect(s.ytext.toString()).toContain('<p style="color: #112233; z-index: -1; position: relative;">B</p>')
    expect(screen.getByTestId('slide-adjust-behind').textContent).toContain('隠れることがあります')
    expect(screen.getByTestId('slide-adjust-panel-note').textContent).toContain('順の指定を消す')
    expect(screen.getByTestId('slide-adjust-name').textContent).toBe('段落「B」')
    s.ip.undo()
    expect(s.ytext.toString()).toBe(SRC)
  })

  test('複製の後に写しを選んでも、「複製しました」を選んだ知らせの前に残す（読み上げで消さない）', async () => {
    const s = setup()
    await pick(s.layer, 2)
    await key(s.layer, 'd', { ctrlKey: true })
    expect(screen.getByTestId('slide-adjust-say').textContent).toBe('段落「B」を複製しました')
    await s.redraw()
    const said = screen.getByTestId('slide-adjust-say').textContent ?? ''
    expect(said.startsWith('段落「B」を複製しました ')).toBe(true)
    expect(said).toContain('を選びました')
  })

  test('中に absolute の子がある流れの中の要素は、順を書かずに断る', async () => {
    const items = ITEMS.map((b) =>
      b.el === 2 ? { ...b, inside: [3] } : b.el === 3 ? { ...b, pos: 'absolute' as const } : b,
    )
    const s = setup(items)
    await pick(s.layer, 2)
    await click('slide-adjust-order-front')
    expect(s.ytext.toString()).toBe(SRC)
    expect(screen.getByTestId('slide-adjust-fail').getAttribute('data-reason')).toBe('cannot')
  })

  test('もう端にいる時は順を書かず、そう言う', async () => {
    const s = setup()
    await pick(s.layer, 4)
    await click('slide-adjust-order-front')
    expect(s.ytext.toString()).toBe(SRC)
    expect(screen.getByTestId('slide-adjust-say').textContent).toContain('端')
  })

  test('「指定を消す」は、インラインに無い種類を押せない', async () => {
    const s = setup()
    await pick(s.layer, 1)
    for (const k of ['move', 'size', 'look', 'order'])
      expect((screen.getByTestId(`slide-adjust-clear-${k}`) as HTMLButtonElement).disabled).toBe(true)
    await click('slide-adjust-swatch-color-text')
    await s.redraw()
    expect((screen.getByTestId('slide-adjust-clear-look') as HTMLButtonElement).disabled).toBe(false)
  })

  test('代わりの文字は画像にだけ出し、1000 文字まで。引用符は参照にして書く', async () => {
    const s = setup()
    await pick(s.layer, 2)
    expect(screen.queryByTestId('slide-adjust-alt')).toBeNull()
    cleanup()
    const t = setup()
    await pick(t.layer, 3)
    const alt = screen.getByTestId('slide-adjust-alt') as HTMLTextAreaElement
    expect(alt.value).toBe('pic')
    expect(alt.maxLength).toBe(1000)
    await typeIn('slide-adjust-alt', 'a "b" & c', { ctrlKey: true })
    expect(t.ytext.toString()).toContain('<img src="x.png" alt="a &quot;b&quot; &amp; c">')
  })

  test('グラフの数字: 読めない文は書かずに欄で知らせる。読める文は中身だけを入れ替える', async () => {
    const s = setup()
    await pick(s.layer, 4)
    const field = screen.getByTestId('slide-adjust-chart-text') as HTMLTextAreaElement
    expect(field.value).toBe('bar\nA,1')
    await act(() => {
      fireEvent.change(field, { target: { value: '' } })
    })
    await click('slide-adjust-chart-write')
    expect(s.ytext.toString()).toBe(SRC)
    expect(field.getAttribute('aria-invalid')).toBe('true')
    await act(() => {
      fireEvent.change(field, { target: { value: 'bar\nA,9' } })
      fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    })
    expect(s.ytext.toString()).toContain('<bp-chart w="400" h="300">\nbar\nA,9\n</bp-chart>')
  })

  test('表のセルは順・複製・消すを出さない。グラフに色の欄を出さない', async () => {
    const s = setup([...ITEMS.slice(0, 2), box(2, 0, { d: 'cell' }), ...ITEMS.slice(3)])
    await pick(s.layer, 2)
    expect(screen.queryByTestId('slide-adjust-duplicate')).toBeNull()
    expect(screen.queryByTestId('slide-adjust-order-front')).toBeNull()
    await key(s.layer, 'Delete')
    expect(s.ytext.toString()).toBe(SRC)
    await key(s.layer, 'Tab')
    await key(s.layer, 'Tab')
    expect(screen.queryByTestId('slide-adjust-colors')).toBeNull()
  })

  test('足す受け口: 一番外の末尾に足す。グラフは上限まで', () => {
    const s = setup()
    const adder = s.adder()
    expect(adder).not.toBeNull()
    expect(adder?.canChart()).toBe(true)
    expect(adder?.add('rect')).toEqual({ ok: true, el: 6 })
    expect(s.ytext.toString().startsWith(SRC)).toBe(true)
    expect(s.ytext.toString()).toContain('\n<div style="position: absolute; left: 520px;')
  })
})
