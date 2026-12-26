// 計画の関数（SPEC_slides_ext_v03 8.5 の 1〜8）の単体テスト: 1人で直した時の形、悪い入力、性質（文字が変わらない）。

import { describe, expect, test } from 'bun:test'
import {
  isBalanced,
  joinedText,
  planAddCol,
  planAddItem,
  planAddMark,
  planAddRow,
  planEqualizeTable,
  planIndent,
  planInsertBreak,
  planKey,
  planLink,
  planListType,
  planOutdent,
  planParagraphToList,
  planRemoveBreak,
  planRemoveCol,
  planRemoveEmptyParagraph,
  planRemoveItem,
  planRemoveMark,
  planRemoveRow,
  planSplitParagraph,
  R1_OPS,
  structNodes,
  STRUCT_LIMITS,
  type StructResult,
  type StructSel,
} from './html-struct'
import { type PasteBlock, planPaste, planRule } from './html-paste'
import { htmlRuns } from './html-runs'
import { applyEdits, planTagEdit, type TagAnchor } from './html-tags'
import { anchorAt as an, selIn as sel } from './struct-yjs'
import { MAX_HTML_BYTES, MAX_LIST_LEVELS, MAX_TABLE_COLS, MAX_TABLE_ROWS } from '../../slides/src/limits'

const LIST = '<ul><li>P</li><li>abcdef</li><li>Y</li></ul>'
const NEST = '<ul><li>P<ul><li>A</li><li>abcdef</li><li>B</li></ul></li><li>Q</li></ul>'
const TBL = '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>'
const IMG = '<img src="attachment:00000000000000000000000000000000" alt="x">'

const next = (r: StructResult) => {
  if (!r.ok) throw new Error(`plan failed: ${r.reason}`)
  return r.next
}
const why = (r: StructResult | { ok: false; reason: string } | { ok: true }) => (r.ok ? 'ok' : r.reason)

describe('上限は packages/slides と同じ', () => {
  test('STRUCT_LIMITS', () => {
    expect(STRUCT_LIMITS.listLevels).toBe(MAX_LIST_LEVELS)
    expect(STRUCT_LIMITS.tableCols).toBe(MAX_TABLE_COLS)
    expect(STRUCT_LIMITS.tableRows).toBe(MAX_TABLE_ROWS)
    expect(STRUCT_LIMITS.slideBytes).toBe(MAX_HTML_BYTES)
  })
})

describe('段落・改行（8.5 の 3）', () => {
  test('段落を割る: 位置に </p><p>。太字の中なら閉じの後に <p></p>', () => {
    expect(
      next(planSplitParagraph('<p>abcdef</p>', an('<p>abcdef</p>', '<p'), sel('<p>abcdef</p>', 'abcdef', 3))),
    ).toBe('<p>abc</p><p>def</p>')
    const B = '<p>a<strong>xy</strong>b</p>'
    expect(next(planSplitParagraph(B, an(B, '<p'), sel(B, 'xy', 1)))).toBe('<p>a<strong>xy</strong>b</p><p></p>')
    expect(
      why(
        planSplitParagraph('<p class="k">ab</p>', an('<p class="k">ab</p>', '<p'), sel('<p class="k">ab</p>', 'ab', 1)),
      ),
    ).toBe('none')
  })

  test('改行を入れる・消す。後ろに文字が無ければ入れない。<pre> の中では入れない', () => {
    const P = '<p>abcd</p>'
    expect(next(planInsertBreak(P, an(P, '<p'), sel(P, 'abcd', 2)))).toBe('<p>ab<br>cd</p>')
    expect(why(planInsertBreak(P, an(P, '<p'), sel(P, 'abcd', 4)))).not.toBe('ok')
    const R = '<pre>ab</pre>'
    expect(why(planInsertBreak(R, an(R, '<pre'), sel(R, 'ab', 1)))).toBe('in_code')
    const BR = '<p>ab<br>cd</p>'
    expect(next(planRemoveBreak(BR, an(BR, '<p'), sel(BR, 'cd', 0), 'back'))).toBe('<p>abcd</p>')
    expect(next(planRemoveBreak(BR, an(BR, '<p'), sel(BR, 'ab', 2), 'forward'))).toBe('<p>abcd</p>')
  })

  test('空の段落を消す', () => {
    const D = '<div><p>a</p><p></p><p>b</p></div>'
    expect(next(planRemoveEmptyParagraph(D, an(D, '<p', 1)))).toBe('<div><p>a</p><p>b</p></div>')
    expect(why(planRemoveEmptyParagraph(D, an(D, '<p', 0)))).not.toBe('ok')
  })
})

describe('リスト（8.5 の 4）', () => {
  test('項目を足す・消す', () => {
    expect(next(planAddItem(LIST, an(LIST, '<li', 1), sel(LIST, 'abcdef', 3)))).toBe(
      '<ul><li>P</li><li>abc</li><li>def</li><li>Y</li></ul>',
    )
    const L0 = '<ul><li>P</li><li></li><li>Y</li></ul>'
    expect(next(planRemoveItem(L0, an(L0, '<li', 1)))).toBe('<ul><li>P</li><li>Y</li></ul>')
  })

  test('下げる・上げる', () => {
    expect(next(planIndent(LIST, an(LIST, '<li', 1), sel(LIST, 'abcdef', 0)))).toBe(
      '<ul><li>P<ul><li>abcdef</li></ul></li><li>Y</li></ul>',
    )
    expect(next(planOutdent(NEST, an(NEST, '<li', 2), sel(NEST, 'abcdef', 0)))).toBe(
      '<ul><li>P<ul><li>A</li></ul></li><li>abcdef<ul><li>B</li></ul></li><li>Q</li></ul>',
    )
    expect(why(planIndent(LIST, an(LIST, '<li', 0), sel(LIST, 'P', 0)))).toBe('no_prev_item')
    expect(why(planOutdent(LIST, an(LIST, '<li', 1), sel(LIST, 'abcdef', 0)))).toBe('none')
  })

  test('3段めは作らない（下げると3段になる・入れ子を持つ項目を下げる）', () => {
    const N = '<ul><li>P<ul><li>A</li><li>abcdef</li></ul></li></ul>'
    expect(why(planIndent(N, an(N, '<li', 2), sel(N, 'abcdef', 0)))).toBe('level_max')
    const N2 = '<ul><li>P</li><li>X<ul><li>a</li></ul></li></ul>'
    expect(why(planIndent(N2, an(N2, '<li', 1), sel(N2, 'X', 0)))).toBe('level_max')
  })

  test('種類を替える・段落をリストに', () => {
    const U = '<ul class="x"><li>a</li></ul>'
    expect(next(planListType(U, an(U, '<li'), null, 'ol'))).toBe('<ol class="x"><li>a</li></ol>')
    const D = '<div><p>abc</p></div>'
    expect(next(planParagraphToList(D, an(D, '<p'), sel(D, 'abc', 0), 'ol'))).toBe('<div><ol><li>abc</li></ol></div>')
  })
})

describe('表（8.5 の 5）', () => {
  test('行・列を足す・消す・そろえる', () => {
    expect(next(planAddRow(TBL, an(TBL, '<td'), 'above'))).toBe(
      '<table><tr><td></td><td></td></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>',
    )
    expect(next(planAddCol(TBL, an(TBL, '<td', 1), 'left'))).toBe(
      '<table><tr><td>1</td><td></td><td>2</td></tr><tr><td>3</td><td></td><td>4</td></tr></table>',
    )
    expect(next(planRemoveRow(TBL, an(TBL, '<td')))).toBe('<table><tr><td>3</td><td>4</td></tr></table>')
    expect(next(planRemoveCol(TBL, an(TBL, '<td')))).toBe('<table><tr><td>2</td></tr><tr><td>4</td></tr></table>')
    const TU = '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></table>'
    expect(why(planAddRow(TU, an(TU, '<td'), 'below'))).toBe('table_uneven')
    expect(next(planEqualizeTable(TU, an(TU, '<td')))).toBe(
      '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td></td></tr></table>',
    )
  })

  test('colspan・rowspan のある表は直さない', () => {
    for (const T of [
      '<table><tr><td colspan="2">1</td></tr><tr><td>3</td><td>4</td></tr></table>',
      '<table><tr><td rowspan="2">1</td><td>2</td></tr><tr><td>4</td></tr></table>',
    ]) {
      expect(why(planAddRow(T, an(T, '<td', 1), 'below'))).toBe('table_shape')
      expect(why(planAddCol(T, an(T, '<td', 1), 'right'))).toBe('table_shape')
      expect(why(planRemoveCol(T, an(T, '<td', 1)))).toBe('table_shape')
    }
  })

  test('5列×8行まで', () => {
    const T8 = `<table>${'<tr><td>1</td></tr>'.repeat(8)}</table>`
    expect(why(planAddRow(T8, an(T8, '<td'), 'below'))).toBe('table_max')
    const T5 = `<table><tr>${'<td>1</td>'.repeat(5)}</tr></table>`
    expect(why(planAddCol(T5, an(T5, '<td'), 'right'))).toBe('table_max')
  })
})

describe('印・リンク（8.5 の 6）', () => {
  const W = '<p>abcdefgh</p>'
  test('付ける・外す', () => {
    expect(next(planAddMark(W, an(W, '<p'), sel(W, 'abcdefgh', 2, 4), 'bold'))).toBe('<p>ab<strong>cd</strong>efgh</p>')
    expect(next(planAddMark(W, an(W, '<p'), sel(W, 'abcdefgh', 2, 4), 'code'))).toBe('<p>ab<code>cd</code>efgh</p>')
    // 外す: 当たった要素ごと外す（`b` も太字として見る。一部だけ外すのは段2）
    const B = '<p>ab<b>cdef</b>gh</p>'
    expect(next(planRemoveMark(B, an(B, '<p'), sel(B, 'cdef', 1, 3), 'bold'))).toBe('<p>abcdefgh</p>')
    const BB = '<p>ab<strong><strong>cd</strong></strong>ef</p>'
    expect(next(planRemoveMark(BB, an(BB, '<p'), sel(BB, 'cd', 1), 'bold'))).toBe('<p>abcdef</p>')
    expect(why(planAddMark(W, an(W, '<p'), sel(W, 'abcdefgh', 2), 'bold'))).toBe('need_range')
    expect(why(planAddMark(W, an(W, '<p'), { run: null, from: 0, to: 2 }, 'bold'))).toBe('cross_runs')
  })

  test('リンクは http・https・mailto だけ（javascript: などは断る）', () => {
    const sel24 = sel(W, 'abcdefgh', 2, 4)
    expect(next(planLink(W, an(W, '<p'), sel24, 'https://ex.com/'))).toBe(
      '<p>ab<a href="https://ex.com/">cd</a>efgh</p>',
    )
    expect(next(planLink(W, an(W, '<p'), sel24, 'mailto:a@example.com'))).toBe(
      '<p>ab<a href="mailto:a@example.com">cd</a>efgh</p>',
    )
    for (const u of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      ' javascript:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      '//ex.com/',
      '/x',
      'https://u:p@example.com/',
      `https://ex.com/${'a'.repeat(2048)}`,
    ]) {
      expect(why(planLink(W, an(W, '<p'), sel24, u))).toBe('link_url')
      expect(why(planAddMark(W, an(W, '<p'), sel24, 'link', u))).toBe('link_url')
    }
    // 引用符・山かっこは属性の中で参照になる
    expect(next(planLink(W, an(W, '<p'), sel24, 'https://ex.com/?q="<x>"'))).toContain(
      'href="https://ex.com/?q=%22%3Cx%3E%22"',
    )
  })
})

describe('属性（8.5 の 7）', () => {
  test('img の src は attachment: だけ（外の URL は断る）', () => {
    for (const v of [
      'https://evil.example/a.png',
      'javascript:alert(1)',
      'attachment:../x',
      'attachment:0000',
      'data:image/png;base64,AAAA',
    ]) {
      const p = planTagEdit(IMG, an(IMG, '<img'), { attrs: { src: v } })
      expect(p.ok).toBe(false)
    }
    const ok = planTagEdit(IMG, an(IMG, '<img'), { attrs: { src: `attachment:${'a'.repeat(32)}` } })
    expect(ok.ok && ok.next).toBe(`<img src="attachment:${'a'.repeat(32)}" alt="x">`)
  })

  test('同じ名前の属性が2つあれば、最初を入れ替えて後ろを消す', () => {
    const two =
      '<img src="attachment:00000000000000000000000000000000" src="attachment:11111111111111111111111111111111">'
    const p = planTagEdit(two, an(two, '<img'), { attrs: { alt: 'y' } })
    expect(p.ok).toBe(true)
    const q = planTagEdit(two, an(two, '<img'), { attrs: { src: `attachment:${'b'.repeat(32)}` } })
    expect(q.ok && q.next).toBe(`<img src="attachment:${'b'.repeat(32)}">`)
  })
})

describe('悪い入力', () => {
  test('閉じていないタグ・古い覚えは anchor で断る', () => {
    const U = '<ul><li>P</li><li>abcdef</ul>'
    expect(why(planIndent(U, an(U, '<li', 1), sel(U, 'abcdef', 0)))).toBe('anchor')
    expect(why(planAddItem(U, an(U, '<li', 1), sel(U, 'abcdef', 3)))).toBe('anchor')
    const UP = '<div><p>abcdef</div>'
    expect(why(planSplitParagraph(UP, an(UP, '<p'), sel(UP, 'abcdef', 3)))).toBe('anchor')
    const stale: TagAnchor = { head: 3, tail: 6, name: 'li' }
    expect(why(planAddItem(LIST, stale, sel(LIST, 'abcdef', 3)))).toBe('anchor')
  })

  test('選びの番号・位置が外れていれば sel', () => {
    const a = an(LIST, '<li', 1)
    for (const s of [
      { run: 99, from: 0, to: 0 },
      { run: -1, from: 0, to: 0 },
      { run: 1, from: 0, to: 99 },
      { run: 1, from: 3, to: 1 },
      { run: 0, from: 0, to: 0 },
    ] as StructSel[])
      expect(['sel', 'frame', 'anchor']).toContain(why(planAddItem(LIST, a, s)))
  })

  test('枠の言う範囲がソースと違えば frame', () => {
    expect(why(planAddItem(LIST, an(LIST, '<li', 1), sel(LIST, 'abcdef', 3), { insideOf: () => [99] }))).toBe('frame')
  })

  test('タグの形の字は、字のまま（参照のまま）動く', () => {
    const T = '<ul><li>&lt;b&gt;x</li></ul>'
    expect(next(planAddItem(T, an(T, '<li'), sel(T, '<b>x', 1)))).toBe('<ul><li>&lt;</li><li>b&gt;x</li></ul>')
  })

  test('1枚の上限を越える足し方は too_big', () => {
    const big = `<ul><li>a</li><li>${'x'.repeat(STRUCT_LIMITS.slideBytes)}</li></ul>`
    expect(why(planAddItem(big, an(big, '<li'), sel(big, 'a', 1)))).toBe('too_big')
  })
})

describe('planKey', () => {
  test('enter は項目・段落、tab は下げる、表の中の tab はセルを動く', () => {
    expect(planKey(LIST, an(LIST, '<li', 1), sel(LIST, 'abcdef', 3), 'enter').ok).toBe(true)
    const k = planKey(TBL, an(TBL, '<td'), sel(TBL, '1', 1), 'tab')
    expect(k.ok && k.op).toBe('cell')
  })
})

describe('境目（レビュー 6・10）', () => {
  test('サロゲートの間で割る・選ぶのは断る（sel）', () => {
    const S = '<p>a\u{1F600}b</p>'
    expect(planSplitParagraph(S, an(S, '<p'), { run: 0, from: 2, to: 2 })).toEqual({ ok: false, reason: 'sel' })
    expect(planAddMark(S, an(S, '<p'), { run: 0, from: 0, to: 2 }, 'bold')).toEqual({ ok: false, reason: 'sel' })
  })
  test('CRLF は1字（LF）と数える', () => {
    const C = '<p>a\r\nbc</p>'
    const r = planSplitParagraph(C, an(C, '<p'), { run: 0, from: 2, to: 2 })
    expect(r.ok && r.next).toBe('<p>a\r\n</p><p>bc</p>')
  })
  test('空の文書は anchor で断る', () => {
    expect(planSplitParagraph('', { head: 0, tail: 0, name: 'p' }, { run: 0, from: 0, to: 0 })).toEqual({
      ok: false,
      reason: 'anchor',
    })
  })
  test('段落を割ると、元の名前の大小のまま', () => {
    const U = '<P>abc</P>'
    const r = planSplitParagraph(U, an(U, '<P'), { run: 0, from: 1, to: 1 })
    expect(r.ok && r.next).toBe('<P>a</P><P>bc</P>')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// 性質: どの操作の後も、文字の区間をつないだ文字が変わらない（形だけを変える操作。消す操作は消した字だけ減る）

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

const SOURCES = [
  LIST,
  NEST,
  TBL,
  '<div><p>abcdef</p><p>gh<strong>ij</strong>kl</p></div>',
  '<p>ab<br>cd<em>ef</em>g</p>',
  '<ol><li>one</li><li>two<ul><li>x</li></ul></li><li>three</li></ol>',
  '<table><tr><th>h1</th><th>h2</th><th>h3</th></tr><tr><td>a</td><td>b</td><td>c</td></tr></table>',
  '<div><p>&lt;tag&gt; &amp; x</p></div>',
  '<p>a<code>xy</code>b <a href="https://ex.com/">ln</a></p>',
  // 空の項目・空の段落・不ぞろいの表・CRLF・サロゲート・打ちながらの書式の元（レビュー 5）
  '<ul><li></li><li>x</li><li>y<ul><li></li></ul></li></ul>',
  '<div><p></p><p>a</p><p></p></div>',
  '<table><tr><td>1</td></tr><tr><td>2</td><td>3</td></tr></table>',
  '<div><p>a\r\nb</p><p>c\r\n</p></div>',
  '<p>a\u{1F600}b<strong>\u{1F600}</strong></p>',
  '<div><p>- ab</p><p>x **yz**</p><p>see https://ex.com/a </p></div>',
  '<p>a<br>b<br><br>c</p>',
  '<p><strong>ab</strong><em>cd</em><code>ef</code><a href="https://ex.com/">gh</a></p>',
]

/** 文字の区間の字と、その位置。 */
function* joinedTextMask(src: string): Generator<[number, string]> {
  for (let i = 0; i < src.length; i++) if (joinedText(src, i, i + 1) !== '') yield [i, src[i] as string]
}

const PASTES: PasteBlock[][] = [
  [{ k: 'p', inl: [{ t: 'Q' }] }],
  [
    { k: 'p', inl: [{ t: 'Q', b: true }] },
    { k: 'p', inl: [{ t: 'R' }] },
  ],
  [
    { k: 'li', inl: [{ t: 'L' }] },
    { k: 'p', inl: [{ t: 'M **n**' }] },
    { k: 'li', lvl: 2, ord: true, inl: [{ t: 'O' }] },
  ],
]

describe('性質', () => {
  test('形だけを変える操作の後、つないだ文字が同じ。消す操作の後は、消した字を除いて同じ。どの後も釣り合う', () => {
    const r = rng(20261212)
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)] as T
    const seen = new Map<string, { tried: number; ok: number }>()
    for (let i = 0; i < 12000; i++) {
      const src = pick(SOURCES)
      const tags = [...src.matchAll(/<(li|p|td|th)\b/g)].map((m) => m.index as number)
      const head = pick(tags)
      const anchor: TagAnchor = { head, tail: src.indexOf('>', head), name: /^<([a-z]+)/.exec(src.slice(head))![1]! }
      const runs = htmlRuns(src, { empty: true })
      // 選びは、たいてい anchor の要素の中の区間から（レビュー 5: 外の区間ばかりで sel に断られないように）
      const el = structNodes(src).find((n) => n.start === head)
      const inside = runs
        .map((x, k) => [x, k] as const)
        .filter(([x]) => el && el.openEnd <= x.start && x.end <= el.closeStart)
      const run = inside.length && r() < 0.85 ? pick(inside)[1] : Math.floor(r() * runs.length)
      const len = runs[run]?.text?.length ?? 0
      // カーソルは、区間の頭と末に寄せる（打ちながらの書式は末、br を消すのは頭で当たる）
      const q = r()
      const f = q < 0.25 ? 0 : q < 0.5 ? len : Math.floor(r() * (len + 1))
      const t = r() < 0.5 ? f : f + Math.floor(r() * (len - f + 1))
      const s: StructSel = { run, from: f, to: t }
      const ops: Array<[string, () => StructResult]> = [
        ['split', () => planSplitParagraph(src, anchor, s)],
        ['br', () => planInsertBreak(src, anchor, s)],
        ['add_item', () => planAddItem(src, anchor, s)],
        ['indent', () => planIndent(src, anchor, s)],
        ['outdent', () => planOutdent(src, anchor, s)],
        ['list_type', () => planListType(src, anchor, s, r() < 0.5 ? 'ul' : 'ol')],
        ['p_to_list', () => planParagraphToList(src, anchor, s, 'ul')],
        ['add_row', () => planAddRow(src, anchor, r() < 0.5 ? 'above' : 'below')],
        ['add_col', () => planAddCol(src, anchor, r() < 0.5 ? 'left' : 'right')],
        ['mark', () => planAddMark(src, anchor, s, pick(['bold', 'italic', 'code'] as const))],
        ['unmark', () => planRemoveMark(src, anchor, s, pick(['bold', 'italic', 'code', 'link'] as const))],
        ['link', () => planLink(src, anchor, s, 'https://ex.com/')],
        ['remove_br', () => planRemoveBreak(src, anchor, s, r() < 0.5 ? 'back' : 'forward')],
        ['remove_item', () => planRemoveItem(src, anchor)],
        ['remove_row', () => planRemoveRow(src, anchor)],
        ['remove_col', () => planRemoveCol(src, anchor)],
        ['remove_p', () => planRemoveEmptyParagraph(src, anchor)],
        ['equalize', () => planEqualizeTable(src, anchor)],
        ['rule', () => planRule(src, anchor, s)],
        ['paste', () => planPaste(src, anchor, s, pick(PASTES))],
      ]
      const [name, make] = pick(ops)
      const plan = make()
      const c = seen.get(name) ?? { tried: 0, ok: 0 }
      seen.set(name, c)
      c.tried++
      if (!plan.ok) continue
      c.ok++
      expect(applyEdits(src, plan.edits)).toBe(plan.next)
      expect(isBalanced(plan.next)).toBe(isBalanced(src))
      expect(plan.r1).toBe(R1_OPS.has(plan.op))
      // 打ちながらの書式は印の字（`**` など）を消し、貼り付けは字を足す（字の確かめは、それぞれの計画の中の (iii)）
      if (name === 'rule' || name === 'paste') continue
      // 差の範囲の外の字はそのまま。差の範囲の中の字は消えるだけ（新しい字は入らない）
      const kept = [...joinedTextMask(src)].filter(([i]) => !plan.edits.some((e) => e.from <= i && i < e.to))
      expect(joinedText(plan.next)).toBe(kept.map(([, c]) => c).join(''))
      if (!plan.edits.some((e) => e.to > e.from && joinedText(src, e.from, e.to) !== '')) {
        expect(joinedText(plan.next)).toBe(joinedText(src))
      }
    }
    // どの操作も、5度以上は通った形で確かめた
    const few = [...seen].filter(([, c]) => c.ok < 5).map(([n, c]) => `${n} ${c.ok}/${c.tried}`)
    expect(few).toEqual([])
    expect(seen.size).toBe(20)
  })
})
