// TJ-1: 開きタグの読み・印・範囲・書き戻し（planTagEdit）・残りかす（SPEC_slides_ext_v03 5.2・6.2・8.2・10.4）。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { annotateAdjust, htmlRuns, runTextEdit } from './html-runs'
import { parseStyleDecls } from './html-style'
import {
  applyEdits,
  applyEditsWith,
  elementRange,
  findResidue,
  htmlTags,
  markedTags,
  markTags,
  planDuplicate,
  planRemove,
  planTagEdit,
  readStrictOpenTag,
  type TagAnchor,
  tagAnchorOf,
  type TextEdit,
} from './html-tags'

/** 開きタグ（`start` の位置）の `style` の宣言（最初の `style`）。 */
function declsAt(src: string, start: number): Array<[string, string]> | null {
  const t = readStrictOpenTag(src, start)
  const s = t?.attrs.find((a) => a.name === 'style')
  if (!t) return null
  return s ? (parseStyleDecls(s.value ?? '')?.map((d) => [d.name, d.value] as [string, string]) ?? null) : []
}
const styleCount = (src: string, start: number) =>
  readStrictOpenTag(src, start)?.attrs.filter((a) => a.name === 'style').length ?? -1

describe('markedTags / markTags', () => {
  test('numbers open tags in order, skipping invisible ones, svg children and raw text', () => {
    const src =
      '<style>p{}</style><section><h1>題</h1><br><p>文<b>太</b></p>' +
      '<svg viewBox="0 0 1 1"><rect/><g><circle/></g></svg>' +
      '<bp-chart w="320" h="200">type: bar\n<p>not a tag</p>\nk,v\nA,1</bp-chart><img src="x" alt=""></section>'
    expect(markedTags(src).map((t) => t.name)).toEqual(['section', 'h1', 'p', 'b', 'svg', 'bp-chart', 'img'])
  })

  test('adds data-bp-el after the name, drops ones the author wrote (J3), keeps everything else', () => {
    const src = '<DIV data-bp-el="7" class="a"><P DATA-BP-EL=\'2\' data-bp-elx="k">x</P><i data-bp-el>y</i></DIV>'
    const { html, tags } = markTags(src)
    expect(tags.map((t) => t.el)).toEqual([0, 1, 2])
    expect(html).toBe(
      '<DIV data-bp-el="0" class="a"><P data-bp-el="1" data-bp-elx="k">x</P><i data-bp-el="2">y</i></DIV>',
    )
  })

  test('the mark goes right after the name as written, even when lowercasing changes its length', () => {
    expect(markTags('<a\u0130 class="k">t</a\u0130>').html).toBe('<a\u0130 data-bp-el="0" class="k">t</a\u0130>')
  })

  test('names end only at the 5 HTML spaces, / and > (NBSP is part of the name, as in the browser)', () => {
    // ブラウザーは `<a b>` を名前 "a b" の要素に読む。印は名前の後ろ（写しの名前を変えない）。
    expect(markTags('<a b>t</a b>').html).toBe('<a b data-bp-el="0">t</a b>')
    expect(markedTags('<a b>t</a b>').map((t) => t.name)).toEqual(['a b'])
    for (const ws of [' ', '\t', '\n', '\f', '\r'])
      expect(markTags(`<p${ws}class="k">t</p>`).html).toBe(`<p data-bp-el="0"${ws}class="k">t</p>`)
    // 属性の名前も同じ: NBSP をはさんだ名前は1つ（書いた人の印ではないので残す）。
    expect(markTags('<p x data-bp-el="1">t</p>').html).toBe('<p data-bp-el="0" x data-bp-el="1">t</p>')
    // 中身を飛ばす要素の閉じタグも、5字か / > で終わる。
    expect(markedTags('<style>a{}</style ></style><p>x</p>').map((t) => t.name)).toEqual(['p'])
  })

  test('drops author marks inside svg too (not numbered)', () => {
    expect(markTags('<svg><g data-bp-el="0"></g></svg>').html).toBe('<svg data-bp-el="0"><g></g></svg>')
  })

  test('annotateAdjust puts both the element marks and the run marks in one copy', () => {
    const src = '<h1 class="t">題</h1><p>一 <b>二</b></p><bp-chart>type: bar\nk,v\nA,1</bp-chart>'
    const { html, tags, runs } = annotateAdjust(src, 3)
    expect(tags.length).toBe(4)
    // 空の区間（`</b>` の後ろ）にも印を付ける（6.2 の `sel` と同じ数え方。TJ-9b）。
    expect(runs.map((r) => r.raw)).toEqual(['題', '一 ', '二', ''])
    expect(html).toBe(
      '<h1 data-bp-el="0" class="t"><!--bp:3:0-->題</h1><p data-bp-el="1"><!--bp:3:1-->一 <b data-bp-el="2"><!--bp:3:2-->二</b><!--bp:3:3--></p>' +
        '<bp-chart data-bp-el="3">type: bar\nk,v\nA,1</bp-chart>',
    )
  })
  test('annotateAdjust: 空の項目・空のセルにも区間の印（TJ-9b）', () => {
    const { html } = annotateAdjust('<ul><li>a</li><li></li></ul><table><tr><td> </td></tr></table>', 1)
    expect(html).toBe(
      '<ul data-bp-el="0"><li data-bp-el="1"><!--bp:1:0-->a</li><li data-bp-el="2"><!--bp:1:1--></li></ul>' +
        '<table data-bp-el="3"><tr data-bp-el="4"><td data-bp-el="5"><!--bp:1:2--> </td></tr></table>',
    )
  })
})

describe('html-runs shares the walk and skips <bp-chart>', () => {
  test('chart text is not a run; text after the chart is', () => {
    const src = '<p>前</p><bp-chart w="300">type: bar\n| a | b |\n| x | 1 |</bp-chart><p>後</p>'
    expect(htmlRuns(src).map((r) => r.raw)).toEqual(['前', '後'])
  })
  test('an unclosed chart runs to the end', () => {
    expect(htmlRuns('<p>前</p><bp-chart>type: bar<p>x</p>').map((r) => r.raw)).toEqual(['前'])
  })
  test('the same tags are seen by both walks', () => {
    const src = '<p a="x>y">t</p><!-- <p> --><style><p></style><bp-chart><b></bp-chart><i>z</i>'
    expect(htmlTags(src).map((t) => `${t.closing ? '/' : ''}${t.name}`)).toEqual([
      'p',
      '/p',
      'style',
      'bp-chart',
      'i',
      '/i',
    ])
  })
})

describe('readStrictOpenTag', () => {
  test('quoted values and boolean attributes', () => {
    const src = `<img src="a.png" alt='x>y' hidden data-a = "1"/>`
    const t = readStrictOpenTag(src, 0)
    expect(t?.attrs.map((a) => [a.name, a.value])).toEqual([
      ['src', 'a.png'],
      ['alt', 'x>y'],
      ['hidden', null],
      ['data-a', '1'],
    ])
    expect(t?.end).toBe(src.length)
    expect(t?.selfClose).toBe(true)
  })
  test.each([
    ['unquoted value', '<div class=a>'],
    ['unclosed quote', '<div class="a>'],
    ['no space between attributes', '<div a="1"b="2">'],
    ['unclosed tag', '<div class="a"'],
    ['stray slash', '<div / class="a">'],
    ['NBSP after the name (another name in HTML)', '<div\u00a0style="color: #000000">'],
  ])('refuses %s', (_, src) => {
    expect(readStrictOpenTag(src, 0)).toBeNull()
  })
  test('NBSP is part of an attribute name, not a separator', () => {
    const t = readStrictOpenTag('<div style\u00a0="color: #000000">', 0)
    expect(t?.attrs.map((a) => a.name)).toEqual(['style\u00a0'])
  })
})

const A0 = (src: string, el = 0) => tagAnchorOf(src, el) as TagAnchor

describe('planTagEdit (single writer)', () => {
  test('replaces a declaration whole, keeps the others and the rest of the source', () => {
    const src = '<p>a</p><div class="c" style="color: #111111; translate: 1px 2px; left: 0px">x</div><p>b</p>'
    const p = planTagEdit(src, A0(src, 1), { style: { translate: '10px 20px' } })
    expect(p.ok).toBe(true)
    if (!p.ok) return
    expect(p.next).toBe(
      '<p>a</p><div class="c" style="color: #111111; translate: 10px 20px; left: 0px">x</div><p>b</p>',
    )
    expect(p.inserted.map((x) => p.next.slice(x.from, x.to))).toEqual(['translate: 10px 20px;'])
  })

  test('appends a missing declaration (adds ; after an unclosed last one)', () => {
    const src = '<div style="color: #111111">x</div>'
    const p = planTagEdit(src, A0(src), { style: { translate: '1px 2px', 'z-index': '3' } })
    expect(p.ok && p.next).toBe('<div style="color: #111111; translate: 1px 2px; z-index: 3;">x</div>')
    const q = planTagEdit(src, A0(src), { style: { color: '#222222', width: '10px' } })
    expect(q.ok && q.next).toBe('<div style="color: #222222; width: 10px;">x</div>')
  })

  test('adds style after the name when there is none; keeps a self-closing tag', () => {
    const src = '<img src="a" alt="b"/>'
    const p = planTagEdit(src, A0(src), { style: { width: '100px', height: '50px', 'box-sizing': 'border-box' } })
    expect(p.ok && p.next).toBe('<img style="width: 100px; height: 50px; box-sizing: border-box;" src="a" alt="b"/>')
  })

  test('same name several times: replaces the last, removes the earlier ones', () => {
    const src = '<div style="translate: 1px 1px; color: #000000; translate: 2px 2px;">x</div>'
    const p = planTagEdit(src, A0(src), { style: { translate: '5px 5px' } })
    expect(p.ok && p.next).toBe('<div style="color: #000000; translate: 5px 5px;">x</div>')
  })

  test('null removes a declaration ("指定を消す")', () => {
    const src = '<div style="color: #000000; z-index: 2; position: relative">x</div>'
    const p = planTagEdit(src, A0(src), { style: { 'z-index': null, position: null } })
    expect(p.ok && p.next).toBe('<div style="color: #000000; ">x</div>')
    expect(declsAt(p.ok ? p.next : '', 0)).toEqual([['color', '#000000']])
  })

  test('two style attributes are merged into the first; moved declarations start to apply (c4 follow-up)', () => {
    const src = '<div style="translate: 1px 1px;" class="k" style="color: #ff0000; translate: 9px 9px;">x</div>'
    const p = planTagEdit(src, A0(src), { style: { 'z-index': '2' } })
    expect(p.ok).toBe(true)
    if (!p.ok) return
    expect(styleCount(p.next, 0)).toBe(1)
    expect(declsAt(p.next, 0)).toEqual([
      ['translate', '1px 1px'],
      ['color', '#ff0000'],
      ['z-index', '2'],
    ])
    expect(p.next).toContain('class="k"')
  })

  test('attributes: alt is escaped; bp-chart w/h; a removed attribute disappears', () => {
    const src = `<img src="a" alt='old'><bp-chart w="320" h="200">type: bar\nk,v\nA,1</bp-chart>`
    const p = planTagEdit(src, A0(src), { attrs: { alt: `"a" & <b> 'c'` } })
    // 属性は丸ごと入れ替える（SPEC_slides_ext_v03 8.5 の 7）: 引用符は `"` にそろう
    expect(p.ok && p.next).toBe(
      `<img src="a" alt="&quot;a&quot; &amp; &lt;b&gt; &#39;c&#39;"><bp-chart w="320" h="200">type: bar\nk,v\nA,1</bp-chart>`,
    )
    const q = planTagEdit(src, A0(src, 1), { attrs: { w: '640', h: '360' } })
    expect(q.ok && q.next).toContain('<bp-chart w="640" h="360">')
    const r = planTagEdit('<img src="a">', A0('<img src="a">'), { attrs: { alt: 'x' } })
    expect(r.ok && r.next).toBe('<img src="a" alt="x">')
    const s = planTagEdit(src, A0(src), { attrs: { alt: null } })
    expect(s.ok && s.next.startsWith('<img src="a">')).toBe(true)
  })

  test('nothing to change: no edits', () => {
    const src = '<div>x</div>'
    const p = planTagEdit(src, A0(src), { style: { color: null } })
    expect(p.ok && p.edits).toEqual([])
  })

  test.each([
    ['unquoted attribute', '<div class=a style="color: #000000">x</div>', 'tag'],
    ['& in style', '<div style="color: #000000; content: &quot;x&quot;">x</div>', 'style'],
    ['/* in style', '<div style="color: #000000 /* c */">x</div>', 'style'],
    ['; inside parentheses', '<div style="background: url(a;b)">x</div>', 'style'],
    ['{ in style', '<div style="color: red}">x</div>', 'style'],
    ['boolean style', '<div style>x</div>', 'style'],
  ])('refuses %s', (_, src, reason) => {
    const p = planTagEdit(src, A0(src), { style: { translate: '1px 2px' } })
    expect(p).toEqual({ ok: false, reason: reason as 'tag' })
  })

  test.each([
    [{ style: { color: 'red' } }],
    [{ style: { background: '#000000' } }],
    [{ style: { color: 'url(https://x.test/)' } }],
    [{ style: { translate: '1px 2px; color: #000000' } }],
    [{ style: { left: '1px" onclick="x' } }],
    [{ attrs: { alt: 'x' } }], // alt は img だけ
    [{ attrs: { onclick: 'x' } }],
    [{ attrs: { style: 'color: red' } }],
    [{ attrs: { w: '79' } }],
  ])('refuses values outside 5.2: %j', (change) => {
    const src = '<div>x</div>'
    expect(planTagEdit(src, A0(src), change)).toEqual({ ok: false, reason: 'value' })
  })

  test('anchors made by hand on an svg child or an unmarked tag are refused', () => {
    const svg = '<svg><a style="color: #000000">x</a></svg>'
    expect(planTagEdit(svg, { head: 5, tail: 30, name: 'a' }, { style: { flex: 'none' } })).toEqual({
      ok: false,
      reason: 'anchor',
    })
    const br = '<p>a<br>b</p>'
    expect(planTagEdit(br, { head: 4, tail: 7, name: 'br' }, { style: { flex: 'none' } })).toEqual({
      ok: false,
      reason: 'anchor',
    })
  })

  test('anchors: collapsed, not on a tag, wrong name, or inside raw text are refused', () => {
    const src = '<div>x</div><p>y</p>'
    expect(planTagEdit(src, { head: 0, tail: 0, name: 'div' }, { style: { flex: 'none' } }).ok).toBe(false)
    expect(planTagEdit(src, { head: 0, tail: 4, name: 'p' }, { style: { flex: 'none' } }).ok).toBe(false)
    expect(planTagEdit(src, { head: 1, tail: 4, name: 'div' }, { style: { flex: 'none' } }).ok).toBe(false)
    expect(planTagEdit(src, { head: null, tail: 4, name: 'div' }, { style: { flex: 'none' } }).ok).toBe(false)
    // 頭と末尾の間に、開きタグが1つちょうど無い（閉じタグを指す・2つにまたがる）
    expect(planTagEdit(src, { head: 6, tail: 11, name: 'div' }, { style: { flex: 'none' } }).ok).toBe(false)
    expect(planTagEdit(src, { head: 0, tail: 14, name: 'div' }, { style: { flex: 'none' } }).ok).toBe(false)
    const raw = '<style><div></style><div>x</div>'
    expect(planTagEdit(raw, { head: 7, tail: 11, name: 'div' }, { style: { flex: 'none' } }).ok).toBe(false)
    expect(planTagEdit(raw, A0(raw), { style: { flex: 'none' } }).ok).toBe(true)
  })

  test('shape after inserting is what was expected (many random tags)', () => {
    // 入れた後の形の確かめ: 宣言の並びが期待どおり、ほかの属性・タグの外は変わらない
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    const names = ['translate', 'left', 'top', 'width', 'color', 'z-index', 'font-size']
    const vals: Record<string, string[]> = {
      translate: ['1px 2px', '-3.5px 0px'],
      left: ['0px', '12px'],
      top: ['5px'],
      width: ['40px', '100.5px'],
      color: ['#000000', 'var(--bp-accent)'],
      'z-index': ['1', '-2'],
      'font-size': ['24px'],
    }
    const pick = (n: string) => (vals[n] as string[])[rnd((vals[n] as string[]).length)] as string
    for (let k = 0; k < 400; k++) {
      const existing = Array.from({ length: rnd(4) }, () => names[rnd(names.length)] as string)
      const value = existing.map((n) => `${n}: ${pick(n)}`).join('; ') + (rnd(2) ? ';' : '')
      const before = `<p>x</p><div id="a"${rnd(2) ? ` style="${value}"` : ''} class="b">t</div><p>y</p>`
      const set: Record<string, string | null> = {}
      for (let j = 0; j < 1 + rnd(3); j++) {
        const n = names[rnd(names.length)] as string
        set[n] = rnd(4) === 0 ? null : pick(n)
      }
      const p = planTagEdit(before, A0(before, 1), { style: set })
      expect(p.ok).toBe(true)
      if (!p.ok) continue
      const got = new Map(declsAt(p.next, 8))
      for (const [n, v] of Object.entries(set)) expect(got.get(n) ?? null).toBe(v)
      expect(p.next.endsWith('class="b">t</div><p>y</p>')).toBe(true)
      expect(p.next.startsWith('<p>x</p><div ')).toBe(true)
      for (const x of p.inserted) expect(p.next.slice(x.from, x.to)).toBe(x.text)
    }
  })
})

describe('elementRange / planRemove / planDuplicate', () => {
  const src =
    '<section><div class="card"><h2>A</h2><p>1<br>2</p><img src="x"></div><div class="card"><h2>B</h2></div></section>'
  test('range of an element and the marks inside it', () => {
    const r = elementRange(src, A0(src, 1))
    expect(r && src.slice(r.start, r.end)).toBe('<div class="card"><h2>A</h2><p>1<br>2</p><img src="x"></div>')
    expect(r?.inside).toEqual([2, 3, 4])
  })
  test('void elements, chart blocks and svg are one block', () => {
    expect(elementRange(src, A0(src, 4))?.inside).toEqual([])
    const c = '<bp-chart w="300">type: bar\n<p>k,v</p>\nA,1</bp-chart><p>x</p>'
    const r = elementRange(c, A0(c))
    expect(r && c.slice(r.start, r.end)).toBe('<bp-chart w="300">type: bar\n<p>k,v</p>\nA,1</bp-chart>')
    const s = '<div><svg><g><rect/></g><text>t</text></svg></div>'
    const q = elementRange(s, A0(s))
    expect(q && s.slice(q.start, q.end)).toBe(s)
    expect(q?.inside).toEqual([1])
  })
  test.each([
    ['unclosed', '<div><p>x</p>'],
    ['mismatch', '<div><p>x</div></p>'],
    ['implicit close', '<div><p>x<p>y</div>'],
    ['html self-closing', '<div><span/>x</div>'],
    ['unclosed chart', '<div><bp-chart>type: bar</div>'],
  ])('refuses %s', (_, s) => {
    expect(elementRange(s, A0(s))).toBeNull()
  })
  test('remove and duplicate only when the frame inside list matches the source', () => {
    expect(planRemove(src, A0(src, 1), [2, 3])).toBeNull()
    const rm = planRemove(src, A0(src, 1), [2, 3, 4]) as TextEdit
    expect(applyEdits(src, [rm])).toBe('<section><div class="card"><h2>B</h2></div></section>')
    const dup = planDuplicate(src, A0(src, 5), [6]) as TextEdit
    expect(applyEdits(src, [dup])).toBe(
      '<section><div class="card"><h2>A</h2><p>1<br>2</p><img src="x"></div><div class="card"><h2>B</h2></div><div class="card"><h2>B</h2></div></section>',
    )
  })
  test('duplicating a freely placed element shifts the copy by 16 px', () => {
    const s = '<div style="position: absolute; left: 100px; top: 40px; width: 50px">x</div>'
    const d = planDuplicate(s, A0(s), []) as TextEdit
    expect(d.insert).toBe('<div style="position: absolute; left: 116px; top: 56px; width: 50px">x</div>')
  })
})

describe('findResidue', () => {
  test('text still inside an open tag is kept; outside is removed; changed text is left alone', () => {
    const inside = '<div style="color: #000000; translate: 1px 2px;">x</div>'
    const at = inside.indexOf('translate')
    expect(findResidue(inside, { from: at, to: at + 19, text: 'translate: 1px 2px;' })).toBeNull()
    const outside = '<p>a</p>translate: 1px 2px;<p>b</p>'
    expect(findResidue(outside, { from: 8, to: 27, text: 'translate: 1px 2px;' })).toEqual({
      from: 8,
      to: 27,
      insert: '',
    })
    expect(findResidue(outside, { from: 8, to: 27, text: 'translate: 9px 2px;' })).toBeNull()
    expect(findResidue(outside, { from: null, to: 27, text: 'translate: 1px 2px;' })).toBeNull()
    const comment = '<!--translate: 1px 2px;--><p>b</p>'
    expect(findResidue(comment, { from: 4, to: 23, text: 'translate: 1px 2px;' })).toEqual({
      from: 4,
      to: 23,
      insert: '',
    })
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// 10.4 同時の直しの場合の表（Yjs 13.6.33。2人の文書を別々に直してから合わせる）

type Rel = { head: Y.RelativePosition; tail: Y.RelativePosition; name: string }

function pair(src: string) {
  const a = new Y.Doc()
  a.getText('t').insert(0, src)
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  return [a, b] as const
}
const text = (d: Y.Doc) => d.getText('t').toString()
function sync(a: Y.Doc, b: Y.Doc) {
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, ua)
  Y.applyUpdate(a, ub)
}
/** 画面の覚え（頭 `<` と末尾 `>` の相対位置）。 */
function remember(d: Y.Doc, el: number): Rel {
  const a = tagAnchorOf(text(d), el) as TagAnchor
  const t = d.getText('t')
  return {
    head: Y.createRelativePositionFromTypeIndex(t, a.head as number),
    tail: Y.createRelativePositionFromTypeIndex(t, a.tail as number),
    name: a.name,
  }
}
const at = (d: Y.Doc, r: Y.RelativePosition) => Y.createAbsolutePositionFromRelativePosition(r, d)?.index ?? null
const resolve = (d: Y.Doc, r: Rel): TagAnchor => ({ head: at(d, r.head), tail: at(d, r.tail), name: r.name })
function apply(d: Y.Doc, edits: readonly TextEdit[]) {
  const t = d.getText('t')
  d.transact(() =>
    applyEditsWith(
      edits,
      (f, n) => t.delete(f, n),
      (f, s) => t.insert(f, s),
    ),
  )
}
/** 書き戻し: 覚えから planTagEdit。入れたら、入れた文字の頭と末尾を相対位置で返す（後始末用）。 */
function write(d: Y.Doc, r: Rel, style: Record<string, string | null>) {
  const p = planTagEdit(text(d), resolve(d, r), { style })
  if (!p.ok) return p
  apply(d, p.edits)
  const t = d.getText('t')
  const pieces = p.inserted.map((x) => ({
    head: Y.createRelativePositionFromTypeIndex(t, x.from),
    tail: Y.createRelativePositionFromTypeIndex(t, x.to - 1),
    text: x.text,
  }))
  return { ...p, pieces }
}
const removeEl = (d: Y.Doc, r: Rel, inside: number[]) => {
  const e = planRemove(text(d), resolve(d, r), inside)
  if (e) apply(d, [e])
  return e
}

describe('10.4 concurrent edits (14 cases)', () => {
  const base = '<h1>題</h1><div class="card" style="translate: 1px 2px; color: #000000;"><p>中</p></div><p>後</p>'

  test('c1 same declaration replaced by both: both survive whole, the later one wins, same on both sides; next write merges', () => {
    const [a, b] = pair(base)
    const ra = remember(a, 1)
    const rb = remember(b, 1)
    expect(write(a, ra, { translate: '10px 10px' }).ok).toBe(true)
    expect(write(b, rb, { translate: '20px 20px' }).ok).toBe(true)
    sync(a, b)
    expect(text(a)).toBe(text(b))
    const start = text(a).indexOf('<div')
    const d = declsAt(text(a), start) as Array<[string, string]>
    const tr = d.filter(([n]) => n === 'translate').map(([, v]) => v)
    expect(tr.sort()).toEqual(['10px 10px', '20px 20px'])
    expect(d.filter(([n]) => n === 'color')).toEqual([['color', '#000000']])
    // 次の書き込みで1つにまとまる
    expect(write(a, ra, { translate: '30px 30px' }).ok).toBe(true)
    sync(a, b)
    expect((declsAt(text(b), start) as Array<[string, string]>).filter(([n]) => n === 'translate')).toEqual([
      ['translate', '30px 30px'],
    ])
  })

  test('c2 different declarations: both survive', () => {
    const [a, b] = pair(base)
    expect(write(a, remember(a, 1), { translate: '5px 5px' }).ok).toBe(true)
    expect(write(b, remember(b, 1), { color: '#ff0000' }).ok).toBe(true)
    sync(a, b)
    expect(text(a)).toBe(text(b))
    expect(declsAt(text(a), text(a).indexOf('<div'))).toEqual([
      ['translate', '5px 5px'],
      ['color', '#ff0000'],
    ])
  })

  test('c3 different declarations appended at the end at once: both survive (also after an unclosed last one)', () => {
    for (const src of [base, '<div style="color: #000000">x</div>']) {
      const [a, b] = pair(src)
      const el = src === base ? 1 : 0
      expect(write(a, remember(a, el), { 'z-index': '2' }).ok).toBe(true)
      expect(write(b, remember(b, el), { left: '7px' }).ok).toBe(true)
      sync(a, b)
      expect(text(a)).toBe(text(b))
      const d = new Map(declsAt(text(a), text(a).indexOf('<div')))
      expect([d.get('z-index'), d.get('left'), d.get('color')]).toEqual(['2', '7px', '#000000'])
      // まだ書ける（`;;` も読める）
      expect(write(a, remember(a, el), { top: '1px' }).ok).toBe(true)
    }
  })

  test('c4 both add style where there is none: two style attributes (first wins); next write merges into one', () => {
    const src = '<div class="k">x</div>'
    const [a, b] = pair(src)
    const ra = remember(a, 0)
    expect(write(a, ra, { translate: '1px 1px' }).ok).toBe(true)
    expect(write(b, remember(b, 0), { color: '#00ff00' }).ok).toBe(true)
    sync(a, b)
    expect(text(a)).toBe(text(b))
    expect(styleCount(text(a), 0)).toBe(2)
    expect(write(a, ra, { 'z-index': '1' }).ok).toBe(true)
    sync(a, b)
    expect(styleCount(text(b), 0)).toBe(1)
    expect(new Map(declsAt(text(b), 0))).toEqual(
      new Map([
        ['translate', '1px 1px'],
        ['color', '#00ff00'],
        ['z-index', '1'],
      ]),
    )
  })

  test.each([
    ['replaces a declaration', base, 2],
    ['appends after a last declaration without ;', '<p>a</p><div style="color: #ff0000">x</div><p>b</p>', 0],
    [
      'appends after a last declaration without ; and a space',
      '<p>a</p><div style="color: #ff0000 ">x</div><p>b</p>',
      0,
    ],
    ['adds style', '<p>a</p><div class="k">x</div><p>b</p>', 0],
  ])('c5 + c9 one removes the element while the other %s: text left outside the tag, then cleaned up', (_, src, n) => {
    const [a, b] = pair(src)
    expect(removeEl(a, remember(a, 1), n === 2 ? [2] : [])).not.toBeNull()
    const removed = text(a)
    const w = write(b, remember(b, 1), { translate: '9px 9px' })
    expect(w.ok).toBe(true)
    sync(a, b)
    expect(text(a)).toBe(text(b))
    expect(text(a)).toContain('translate: 9px 9px;') // c5: タグの外に残る
    expect(text(a)).not.toContain('<div')
    // c9: 書いた人の画面が、入れた文字の頭と末尾を覚えていて、タグの外なら自分で消す
    if (!('pieces' in w)) throw new Error('no pieces')
    for (const piece of w.pieces) {
      const from = at(b, piece.head)
      const tail = at(b, piece.tail)
      const e = findResidue(text(b), { from, to: tail === null ? null : tail + 1, text: piece.text })
      expect(e).not.toBeNull()
      if (e) apply(b, [e])
    }
    sync(a, b)
    expect(text(b)).toBe(removed)
    expect(text(a)).toBe(removed)
  })

  test('c6 one edits the text inside, the other the style: both survive', () => {
    const [a, b] = pair(base)
    const src = text(a)
    const run = htmlRuns(src).find((r) => r.raw === '中') as { start: number; end: number }
    const e = runTextEdit(src, run, '中', '中身') as TextEdit
    apply(a, [e])
    expect(write(b, remember(b, 1), { translate: '3px 3px' }).ok).toBe(true)
    sync(a, b)
    expect(text(a)).toBe(text(b))
    expect(text(a)).toContain('<p>中身</p>')
    expect(new Map(declsAt(text(a), text(a).indexOf('<div'))).get('translate')).toBe('3px 3px')
  })

  test('c7 an element added before: the anchors still point at the same open tag', () => {
    const [a, b] = pair(base)
    const rb = remember(b, 1)
    a.getText('t').insert(0, '<div class="card" style="color: #111111;"><p>新</p></div>')
    sync(a, b)
    const r = resolve(b, rb)
    expect(text(b).slice(r.head as number, (r.tail as number) + 1)).toBe(
      '<div class="card" style="translate: 1px 2px; color: #000000;">',
    )
    expect(write(b, rb, { translate: '4px 4px' }).ok).toBe(true)
    expect(text(b).startsWith('<div class="card" style="color: #111111;">')).toBe(true)
    expect(text(b)).toContain('style="translate: 4px 4px; color: #000000;"')
  })

  test('c8 the open tag removed: one anchor slides to the next tag (wrong); two anchors collapse (refused)', () => {
    const src = '<div class="x">1</div><div class="x">2</div>'
    const [a, b] = pair(src)
    const rb = remember(b, 0)
    a.getText('t').delete(0, '<div class="x">'.length)
    sync(a, b)
    const r = resolve(b, rb)
    // 頭だけなら、次の開きタグ（2つめのカード）を指してしまう
    expect(readStrictOpenTag(text(b), text(b).indexOf('<div'))?.name).toBe('div')
    expect(r.head).toBe(r.tail)
    expect(planTagEdit(text(b), r, { style: { flex: 'none' } })).toEqual({ ok: false, reason: 'anchor' })
  })

  test('c10 three identical cards, the first removed by the other: anchors collapse, nothing is written', () => {
    const card = '<div class="card"><p>x</p></div>'
    const [a, b] = pair(card + card + card)
    const rb = remember(b, 0)
    expect(removeEl(a, remember(a, 0), [1])).not.toBeNull()
    sync(a, b)
    expect(write(b, rb, { translate: '1px 1px' })).toEqual({ ok: false, reason: 'anchor' })
    expect(text(b)).toBe(card + card)
  })

  test('c11 the other rewrote class inside the tag: a live tag is still between the anchors, so it is written', () => {
    const [a, b] = pair(base)
    const rb = remember(b, 1)
    const t = a.getText('t')
    const i = text(a).indexOf('card')
    a.transact(() => {
      t.delete(i, 4)
      t.insert(i, 'card big')
    })
    sync(a, b)
    expect(write(b, rb, { translate: '6px 6px' }).ok).toBe(true)
    sync(a, b)
    expect(text(a)).toContain('<div class="card big" style="translate: 6px 6px; color: #000000;">')
  })

  test('c12 the other replaced the open tag with another tag: anchors collapse, nothing is written', () => {
    const [a, b] = pair(base)
    const rb = remember(b, 1)
    const t = a.getText('t')
    const s = text(a)
    const open = '<div class="card" style="translate: 1px 2px; color: #000000;">'
    const i = s.indexOf(open)
    const j = s.indexOf('</div>')
    a.transact(() => {
      t.delete(j, 6)
      t.insert(j, '</section>')
      t.delete(i, open.length)
      t.insert(i, '<section class="card">')
    })
    sync(a, b)
    const r = resolve(b, rb)
    expect(r.head).toBe(r.tail)
    expect(write(b, rb, { translate: '1px 1px' })).toEqual({ ok: false, reason: 'anchor' })
  })

  test('c13 both duplicate the same element at once: two copies, nothing broken', () => {
    const [a, b] = pair(base)
    for (const d of [a, b]) {
      const e = planDuplicate(text(d), resolve(d, remember(d, 1)), [2]) as TextEdit
      apply(d, [e])
    }
    sync(a, b)
    expect(text(a)).toBe(text(b))
    const s = text(a)
    expect(s.split('<div class="card"').length - 1).toBe(3)
    expect(markedTags(s).filter((t) => t.name === 'div').length).toBe(3)
    for (const t of markedTags(s).filter((x) => x.name === 'div'))
      expect(elementRange(s, { head: t.start, tail: t.end - 1, name: 'div' })).not.toBeNull()
  })

  test('c14 both remove the same element at once: removed once', () => {
    const [a, b] = pair(base)
    removeEl(a, remember(a, 1), [2])
    removeEl(b, remember(b, 1), [2])
    sync(a, b)
    expect(text(a)).toBe(text(b))
    expect(text(a)).toBe('<h1>題</h1><p>後</p>')
  })
})
