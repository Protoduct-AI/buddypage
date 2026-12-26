// TJ-5: その2の純粋な関数（ops.ts）。色・文字の大きさ・順・「指定を消す」・足す・グラフの数字。
import { describe, expect, test } from 'bun:test'
import type { ElBox } from '@app/content/slide/protocol'
import { ADJUST_LIMITS, markedTags, parseStyleDecls, readStrictOpenTag } from '@app/shared'
import { MAX_BP_CHARTS } from '@app/slides'
import {
  absInside,
  ADD_KINDS,
  addTemplate,
  CLEAR_KINDS,
  canArrange,
  canColor,
  canFontSize,
  chartTextAt,
  clearChange,
  colorValue,
  decodeAttr,
  fontSizeChange,
  ORDER_MOVES,
  orderChange,
  orderZ,
  outerBalanced,
  planAppend,
  planChartText,
  readTagState,
  tooManyCharts,
} from './ops'

const box = (el: number, extra: Partial<ElBox> = {}): ElBox => ({
  el,
  n: 1,
  up: 0,
  inside: [],
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  lw: 200,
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
  txt: true,
  anch: false,
  ...extra,
})

describe('できること', () => {
  test('色はグラフと svg に出さない。文字の大きさは直に文字がある時だけ。表のセルは順・複製・消すを出さない', () => {
    expect(canColor(box(1), 'p')).toBe(true)
    expect(canColor(box(1), 'svg')).toBe(false)
    expect(canColor(box(1), 'bp-chart')).toBe(false)
    expect(canColor(box(1, { n: 2 }), 'p')).toBe(false)
    expect(canFontSize(box(1, { txt: false }), 'div')).toBe(false)
    expect(canArrange(box(1, { d: 'cell' }))).toBe(false)
    expect(canArrange(box(1))).toBe(true)
  })
})

describe('今の値', () => {
  test('インラインの宣言（同じ名前は最後）と alt、グラフの大きさの属性を読む', () => {
    const src = '<img alt="a &amp; b" style="color: red; color: #112233">'
    const s = readTagState(src, 0)
    expect(s?.decls).toEqual({ color: '#112233' })
    expect(decodeAttr(s?.alt ?? '')).toBe('a & b')
    expect(readTagState('<bp-chart w="400">', 0)?.chartSize).toBe(true)
    expect(readTagState('<p style="color: red; }">', 0)?.decls ?? null).toBeNull()
  })

  test('色の欄は #rgb と #rrggbb だけ（小文字に）。文字の大きさは 8〜400', () => {
    expect(colorValue(' #ABC ')).toBe('#aabbcc')
    expect(colorValue('#A1B2C3')).toBe('#a1b2c3')
    expect(colorValue('red')).toBeNull()
    expect(colorValue('#12345')).toBeNull()
    expect(fontSizeChange(24.25)).toEqual({ style: { 'font-size': '24.3px' } })
    expect(fontSizeChange(ADJUST_LIMITS.fontMin - 1)).toBeNull()
    expect(fontSizeChange(ADJUST_LIMITS.fontMax + 1)).toBeNull()
    expect(fontSizeChange(Number.NaN)).toBeNull()
  })
})

describe('順', () => {
  // 1 と 2 と 3 が重なる。4 は重ならない。
  const items = [box(0, { up: null, w: 1280, h: 720, x: 0, y: 0 }), box(1), box(2), box(3, { z: 5 }), box(4, { x: 900 })]

  test('前へ・後ろへは重なっている兄弟の1つ上・下。重ならない兄弟は数えない', () => {
    expect(orderZ(items, 1, 'forward')).toBe(1)
    expect(orderZ(items, 1, 'front')).toBe(6)
    expect(orderZ(items, 2, 'backward')).toBe(-1)
    expect(orderZ(items, 2, 'back')).toBe(-1)
    expect(orderZ(items, 3, 'forward')).toBeNull()
    expect(orderZ(items, 1, 'back')).toBeNull()
    expect(orderZ(items, 4, 'front')).toBeNull()
  })

  test('範囲の外になる時は端の数で止める（書くのは −999〜999）', () => {
    const big = [box(1), box(2, { z: ADJUST_LIMITS.zMax })]
    expect(orderZ(big, 1, 'front')).toBe(ADJUST_LIMITS.zMax)
    const low = [box(1, { z: ADJUST_LIMITS.zMin }), box(2)]
    expect(orderZ(low, 2, 'back')).toBe(ADJUST_LIMITS.zMin)
    // もう端の数を書いてあれば、何もしない。
    expect(orderZ([box(1, { z: ADJUST_LIMITS.zMax }), box(2, { z: ADJUST_LIMITS.zMax })], 1, 'front')).toBeNull()
  })

  test('流れの中の要素に書くのは relative だけ。absolute はどの位置でも書かない', () => {
    for (const pos of ['static', 'relative', 'absolute', 'fixed', 'sticky'] as const) {
      const c = orderChange(box(1, { pos }), 2)
      expect(c.style?.position ?? null).toBe(pos === 'static' ? 'relative' : null)
      expect(JSON.stringify(c)).not.toContain('absolute')
    }
  })
})

test('absInside: 中（子孫）に absolute の要素があるか', () => {
  const outer = box(1, { inside: [2, 3] })
  expect(absInside([outer, box(2), box(3, { pos: 'absolute' })], outer)).toBe(true)
  expect(absInside([outer, box(2), box(3, { pos: 'relative' }), box(4, { pos: 'absolute' })], outer)).toBe(false)
})

describe('指定を消す', () => {
  const st = (style: string, tag = 'div') => readTagState(`<${tag} style="${style}">`, 0)!
  test('動き・大きさ・見た目・順の宣言だけを消す。absolute は消さない', () => {
    expect(clearChange('move', st('translate: 4px 2px; color: red'))).toEqual({ style: { translate: null } })
    expect(clearChange('size', st('width: 10px; box-sizing: border-box; flex: none'))).toEqual({
      style: { width: null, 'box-sizing': null, flex: null },
    })
    expect(clearChange('size', st('box-sizing: content-box'))).toBeNull()
    expect(clearChange('look', st('color: red; font-size: 20px; margin: 0'))).toEqual({
      style: { color: null, 'font-size': null },
    })
    expect(clearChange('order', st('position: relative; z-index: 3'))).toEqual({
      style: { 'z-index': null, position: null },
    })
    expect(clearChange('order', st('position: absolute; z-index: 3'))).toEqual({ style: { 'z-index': null } })
    expect(clearChange('order', st('position: relative'))).toBeNull()
    // 中に absolute の子がある時は position を残す（子の基準を変えない）。
    expect(clearChange('order', st('position: relative; z-index: 3'), true)).toEqual({ style: { 'z-index': null } })
    expect(clearChange('size', readTagState('<bp-chart w="300" h="200">', 0)!)).toEqual({
      attrs: { w: null, h: null },
    })
    for (const k of CLEAR_KINDS) expect(JSON.stringify(clearChange(k, st('color: red')) ?? {})).not.toContain('absolute')
  })
})

describe('足す', () => {
  test('どの型も、厳しく読める開きタグと、8.2 の小さな文法で読める style で書く', () => {
    for (const kind of ADD_KINDS) {
      const html = addTemplate(kind, { text: 'A <b> & c', imageId: 'abc_123', chart: 'bar\nA,1' })
      expect(html).not.toBeNull()
      const tag = readStrictOpenTag(html!, 0)
      expect(tag).not.toBeNull()
      const style = tag!.attrs.find((a) => a.name === 'style')?.value ?? ''
      expect(parseStyleDecls(style)).not.toBeNull()
      expect(outerBalanced(html!)).toBe(true)
    }
    expect(addTemplate('text', { text: '<b>' })).toContain('&lt;b&gt;')
    expect(addTemplate('image', { imageId: 'bad"id' })).toBeNull()
    expect(addTemplate('image')).toBeNull()
  })

  test('一番外が釣り合っている時だけ、末尾に足す。印の番号は足した要素', () => {
    const src = '<div><p>A</p></div>'
    const plan = planAppend(src, '<p>B</p>')
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.next).toBe('<div><p>A</p></div>\n<p>B</p>\n')
    expect(markedTags(plan.next)[plan.el]?.name).toBe('p')
    expect(markedTags(plan.next)[plan.el]?.start).toBe(src.length + 1)
    for (const bad of ['<div><p>A</p>', '<div>A</span></div>', '<!-- open', '<p>A', '<div/>', '<style>a']) {
      expect(outerBalanced(bad)).toBe(false)
      expect(planAppend(bad, '<p>B</p>')).toEqual({ ok: false, reason: 'unbalanced' })
    }
    expect(outerBalanced('<img src="x"><br><svg><path/></svg>')).toBe(true)
  })

  test('グラフは1枚に上限まで', () => {
    const one = '<bp-chart>\nbar\nA,1\n</bp-chart>'
    expect(tooManyCharts(one.repeat(MAX_BP_CHARTS - 1), one)).toBe(false)
    expect(tooManyCharts(one.repeat(MAX_BP_CHARTS), one)).toBe(true)
    expect(tooManyCharts(one.repeat(MAX_BP_CHARTS), '<p>x</p>')).toBe(false)
  })
})

describe('グラフの数字', () => {
  const src = '<p>x</p><bp-chart w="400" style="left: 1px">\nbar\nA,1\n</bp-chart>'
  const at = src.indexOf('<bp-chart')
  test('中身だけを入れ替える（属性に触らない。& と < は参照に）。読めない文は入れない', () => {
    expect(chartTextAt(src, at)).toBe('bar\nA,1')
    const plan = planChartText(src, at, 'bar\nA & <B>,2\r\n')
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const next = src.slice(0, plan.edit.from) + plan.edit.insert + src.slice(plan.edit.to)
    expect(next).toBe('<p>x</p><bp-chart w="400" style="left: 1px">\nbar\nA &amp; &lt;B&gt;,2\n</bp-chart>')
    expect(chartTextAt(next, at)).toBe('bar\nA & <B>,2')
    expect(planChartText(src, at, '')).toEqual({ ok: false, reason: 'chart' })
    // 強調の行が無くなる文は、読めないので入れない。
    const hl = '<bp-chart highlight="A">\nbar\nA,1\nB,2\n</bp-chart>'
    expect(planChartText(hl, 0, 'bar\nB,2')).toEqual({ ok: false, reason: 'chart' })
    expect(planChartText(hl, 0, 'bar\nA,3\nB,2').ok).toBe(true)
    expect(planChartText('<bp-chart>\nbar', 0, 'bar\nA,1')).toEqual({ ok: false, reason: 'anchor' })
  })
})

test('並べる順は、前へ・後ろへ・一番前・一番後ろ', () => {
  expect(ORDER_MOVES).toEqual(['forward', 'backward', 'front', 'back'])
})
