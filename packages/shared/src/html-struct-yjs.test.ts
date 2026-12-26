// SPEC_slides_ext_v03 10.6（TJ-9 の同時の直しの場合の表）を、計画の関数と後始末で、実際の Yjs（13.6.33）の上で確かめる。
// どの場合も、クライアントの番号を入れ替えた2つの順で回す。2人の文字が違えば `sync` が投げる。

import { describe, expect, test } from 'bun:test'
import {
  planAddCol,
  planAddItem,
  planAddMark,
  planAddRow,
  planIndent,
  planInsertBreak,
  planListType,
  planOutdent,
  planParagraphToList,
  planRemoveBreak,
  planRemoveCol,
  planRemoveItem,
  planRemoveMark,
  planRemoveRow,
  planSplitParagraph,
  tableShape,
  structNodes,
  type StructPlan,
} from './html-struct'
import { cleanupPlan, strayText, undoBroke } from './html-struct-cleanup'
import { type PasteBlock, planPaste, planRule } from './html-paste'
import { planTagEdit } from './html-tags'
import {
  act,
  anchorAt as an,
  at,
  balanced,
  cleanBoth,
  cleanupOf,
  cut,
  inputOf,
  label,
  type Memory,
  ORDERS,
  OP,
  pair,
  put,
  runCleanup,
  S,
  type Side,
  selIn as sel,
  sync,
  typeAt,
} from './struct-yjs'

const LIST = '<ul><li>P</li><li>abcdef</li><li>Y</li></ul>'
const LIST0 = '<ul><li>P</li><li></li><li>Y</li></ul>'
const NEST = '<ul><li>P<ul><li>A</li><li>abcdef</li><li>B</li></ul></li><li>Q</li></ul>'
const WR = '<p>abcdefghij</p>'
const PA = '<p>abcdef</p>'
const DP = '<div><p>abcdef</p></div>'
const D2 = '<div><p>- abcdef</p></div>'
const P1 = '<p>ab **cd**</p>'
const P4 = '<div><p>abcdef</p><p>z</p></div>'
const P9 = '<div><p>ab **cd**</p><p>z</p></div>'
const TBL = '<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>'

type Act = (src: string, a: Side, b: Side) => [Memory | null, Memory | null]
interface Run {
  merged: string
  ra: string | null
  rb: string | null
  after: string
}

/** 2人が別々に直し、合わせ、2人の画面が同時に後始末をして、もう一度合わせる。 */
function run2(src: string, order: readonly [number, number], f: Act): Run {
  const [a, b] = pair(src, order[0], order[1])
  const [ma, mb] = f(src, a, b)
  const merged = sync(a, b)
  return { merged, ...cleanBoth(a, ma, b, mb) }
}

/** 2つの順で回し、結果を返す。 */
const both = (src: string, f: Act) => ORDERS.map((o) => run2(src, o, f))

const ok = (p: unknown): StructPlan => {
  const r = p as StructPlan | { ok: false; reason: string }
  if (!r.ok) throw new Error(`plan failed: ${r.reason}`)
  return r
}
const indentOf = (s: string, nth: number, text: string) => planIndent(s, an(s, '<li', nth), sel(s, text, 0))
const markOf = (s: string, f: number, t: number, kind: 'bold' | 'italic', text = 'abcdef') =>
  planAddMark(s, an(s, '<p'), sel(s, text, f, t), kind)
const rowOf = (s: string) => planAddRow(s, an(s, '<td'), 'below')
const colOf = (s: string) => planAddCol(s, an(s, '<td'), 'right')
const ruleAt = (s: string, text: string, off: number) => planRule(s, an(s, '<p'), sel(s, text, off))
const toList = (s: string, text = 'abcdef') => planParagraphToList(s, an(s, '<p'), sel(s, text, 0), 'ul')
const paras = (...t: string[]): PasteBlock[] => t.map((x) => ({ k: 'p', inl: [{ t: x }] }))
const pasteAt = (s: string, blocks: PasteBlock[], text = 'abcdef', off = 3, anchor = '<p') =>
  planPaste(s, an(s, anchor), sel(s, text, off), blocks)

// ---------------------------------------------------------------------------------------------------------------------

describe('10.6 リスト', () => {
  test('d1 同じ項目の末で同時に enter: 空の項目が2つ、R1 に当てない', () => {
    for (const r of both(LIST, (s, a, b) => [
      act(a, planAddItem(s, an(s, '<li', 1), sel(s, 'abcdef', 6))),
      act(b, planAddItem(s, an(s, '<li', 1), sel(s, 'abcdef', 6))),
    ])) {
      expect(r.merged).toBe('<ul><li>P</li><li>abcdef</li><li></li><li></li><li>Y</li></ul>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
      expect(r.after).toBe(r.merged)
    }
  })

  test('d2 途中で割る ∥ 同じ項目の前半と後半に打つ: 両方残る', () => {
    for (const r of both(LIST, (s, a, b) => {
      const m = act(a, planAddItem(s, an(s, '<li', 1), sel(s, 'abcdef', 3)))
      typeAt(b, at(s, 'def') + 2, 'Z')
      typeAt(b, at(s, 'abc') + 1, 'X')
      return [m, null]
    })) {
      expect(r.after).toBe('<ul><li>P</li><li>aXbc</li><li>deZf</li><li>Y</li></ul>')
      expect(r.ra).toBe('none')
    }
  })

  test('d2b 割る ∥ ちょうど同じ位置に打つ: 前の項目の末か、後ろの項目の頭（番号の順で変わる）', () => {
    const got = both(LIST, (s, a, b) => {
      const m = act(a, planAddItem(s, an(s, '<li', 1), sel(s, 'abcdef', 3)))
      typeAt(b, at(s, 'def'), 'X')
      return [m, null]
    }).map((r) => r.after)
    expect(new Set(got)).toEqual(
      new Set([
        '<ul><li>P</li><li>abc</li><li>Xdef</li><li>Y</li></ul>',
        '<ul><li>P</li><li>abcX</li><li>def</li><li>Y</li></ul>',
      ]),
    )
  })

  test('d3・e1 空の項目を消す ∥ そこに打つ: 字がリストの直下 → R4 で取り消すと、項目の中に戻る', () => {
    for (const r of both(LIST0, (s, a, b) => {
      const m = act(a, planRemoveItem(s, an(s, '<li', 1)))
      typeAt(b, at(s, '<li></li>') + 4, 'new')
      return [m, null]
    })) {
      expect(r.merged).toBe('<ul><li>P</li>new<li>Y</li></ul>')
      expect(strayText(r.merged).length).toBe(1)
      expect(r.ra).toBe('R4:undo')
      expect(r.after).toBe('<ul><li>P</li><li>new</li><li>Y</li></ul>')
    }
  })

  test('R4 で、取り消しの一番上でなければ、触らず案内', () => {
    const [a, b] = pair(LIST0, 1, 2)
    const m = act(a, planRemoveItem(LIST0, an(LIST0, '<li', 1)))
    typeAt(b, at(LIST0, '<li></li>') + 4, 'new')
    sync(a, b)
    expect(label(cleanupOf(a, m, false))).toBe('R4:leave')
  })

  test('d4 項目を消す ∥ その項目を割る: 崩れ → 割った人が R3 (1)', () => {
    for (const r of both(LIST, (s, a, b) => {
      cut(a, at(s, '<li>abcdef'), at(s, '<li>abcdef') + 15)
      return [null, act(b, planAddItem(s, an(s, '<li', 1), sel(s, 'abcdef', 3)))]
    })) {
      expect(balanced(r.merged)).toBe(false)
      expect(r.rb).toBe('R3(1)')
      expect(r.after).toBe('<ul><li>P</li><li>Y</li></ul>')
    }
  })

  test('d5・d10 下げる ∥ その項目・前の項目に打つ: 両方残る', () => {
    for (const r of both(LIST, (s, a, b) => {
      const m = act(a, indentOf(s, 1, 'abcdef'))
      typeAt(b, at(s, 'def'), 'X')
      return [m, null]
    })) {
      expect(r.after).toBe('<ul><li>P<ul><li>abcXdef</li></ul></li><li>Y</li></ul>')
      expect(r.ra).toBe('none')
    }
    for (const r of both(LIST, (s, a, b) => {
      const m = act(a, indentOf(s, 1, 'abcdef'))
      typeAt(b, at(s, 'P') + 1, 'Z')
      return [m, null]
    })) {
      expect(r.after).toBe('<ul><li>PZ<ul><li>abcdef</li></ul></li><li>Y</li></ul>')
      expect(r.ra).toBe('none')
    }
  })

  test('d6 同じ項目を2人が下げる: 二重で崩れ → 後ろの人が R1 で消し、1回下げた形', () => {
    const one = ok(indentOf(LIST, 1, 'abcdef')).next
    for (const r of both(LIST, (s, a, b) => [act(a, indentOf(s, 1, 'abcdef')), act(b, indentOf(s, 1, 'abcdef'))])) {
      expect(balanced(r.merged)).toBe(false)
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe(one)
    }
  })

  test('d7 X を下げる ∥ 次の Y を下げる: 番号の順で変わる', () => {
    const [r1, r2] = both(LIST, (s, a, b) => [act(a, indentOf(s, 1, 'abcdef')), act(b, indentOf(s, 2, 'Y'))])
    // 片方の順: 崩れ → 2人が同時に後始末をすると、2人とも戻し、どちらも下がらない
    expect(balanced(r1!.merged)).toBe(false)
    expect([r1!.ra, r1!.rb]).toEqual(['R3(2)', 'R3(2)'])
    expect(r1!.after).toBe(LIST)
    // もう片方の順: 釣り合う（X も Y も下がる。X の中に空の <ul></ul>）
    expect(r2!.merged).toBe('<ul><li>P<ul><li>abcdef<ul></ul></li><li>Y</li></ul></li></ul>')
    expect([r2!.ra, r2!.rb]).toEqual(['none', 'none'])
  })

  test('d7 崩れる順で、Y を下げた人の画面だけが後始末: X だけ下がった形', () => {
    const [a, b] = pair(LIST, 1, 2)
    act(a, indentOf(LIST, 1, 'abcdef'))
    const mb = act(b, indentOf(LIST, 2, 'Y'))
    sync(a, b)
    const r = cleanupOf(b, mb)
    runCleanup(b, r)
    expect(label(r)).toBe('R3(2)')
    expect(sync(a, b)).toBe('<ul><li>P<ul><li>abcdef</li></ul></li><li>Y</li></ul>')
  })

  test('d8 X を下げる ∥ 前の項目 P の末で enter: 新しい空の項目が X を2段めに持つ', () => {
    for (const r of both(LIST, (s, a, b) => [
      act(a, indentOf(s, 1, 'abcdef')),
      act(b, planAddItem(s, an(s, '<li', 0), sel(s, 'P', 1))),
    ])) {
      expect(r.after).toBe('<ul><li>P</li><li><ul><li>abcdef</li></ul></li><li>Y</li></ul>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('d9 X を下げる ∥ 前の項目 P を消す: 崩れ → 下げた人が R3 (1)、X は下がらない', () => {
    for (const r of both(LIST, (s, a, b) => {
      const m = act(a, indentOf(s, 1, 'abcdef'))
      cut(b, at(s, '<li>P'), at(s, '<li>P') + 10)
      return [m, null]
    })) {
      expect(balanced(r.merged)).toBe(false)
      expect(r.ra).toBe('R3(1)')
      expect(r.after).toBe('<ul><li>abcdef</li><li>Y</li></ul>')
    }
  })

  test('d9b X を下げる ∥ X を消す: 釣り合う。P の中に空の <ul></ul>', () => {
    for (const r of both(LIST, (s, a, b) => {
      const m = act(a, indentOf(s, 1, 'abcdef'))
      cut(b, at(s, '<li>abcdef'), at(s, '<li>abcdef') + 15)
      return [m, null]
    })) {
      expect(r.after).toBe('<ul><li>P<ul></ul></li><li>Y</li></ul>')
      expect(r.ra).toBe('none')
    }
  })

  test('d11 同じ項目を2人が上げる: 崩れ → 後ろの人が R1、1回上げた形', () => {
    const outd = (s: string) => planOutdent(s, an(s, '<li', 2), sel(s, 'abcdef', 0))
    const one = ok(outd(NEST)).next
    for (const r of both(NEST, (s, a, b) => [act(a, outd(s)), act(b, outd(s))])) {
      expect(balanced(r.merged)).toBe(false)
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe(one)
    }
  })

  test('d12 上げる ∥ その項目に打つ: 両方残る', () => {
    for (const r of both(NEST, (s, a, b) => {
      const m = act(a, planOutdent(s, an(s, '<li', 2), sel(s, 'abcdef', 0)))
      typeAt(b, at(s, 'def') + 3, 'Z')
      typeAt(b, at(s, 'def'), 'X')
      return [m, null]
    })) {
      expect(r.after).toBe('<ul><li>P<ul><li>A</li></ul></li><li>abcXdefZ<ul><li>B</li></ul></li><li>Q</li></ul>')
      expect(r.ra).toBe('none')
    }
  })

  test('e7・d24 2人が同時に種類を替える: <olol>（釣り合って見える）→ 後ろの人が R1、<ol>', () => {
    const UL = '<ul class="x"><li>a</li></ul>'
    const ty = (s: string) => planListType(s, an(s, '<li'), null, 'ol')
    for (const r of both(UL, (s, a, b) => [act(a, ty(s)), act(b, ty(s))])) {
      expect(r.merged).toBe('<olol class="x"><li>a</li></olol>')
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe('<ol class="x"><li>a</li></ol>')
    }
  })

  test('e8 同じ空の項目を2人が消す: 1回消えるだけ', () => {
    const rm = (s: string) => planRemoveItem(s, an(s, '<li', 1))
    for (const r of both(LIST0, (s, a, b) => [act(a, rm(s)), act(b, rm(s))])) {
      expect(r.after).toBe('<ul><li>P</li><li>Y</li></ul>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })
})

describe('10.6 印・改行・属性', () => {
  test('d13・g3 同じ範囲を2人が太字: 二重 → 後ろの人が R1、<strong> が1つ', () => {
    for (const r of both(WR, (s, a, b) => [act(a, markOf(s, 2, 6, 'bold')), act(b, markOf(s, 2, 6, 'bold'))])) {
      expect(r.merged).toBe('<p>ab<strong><strong>cdef</strong></strong>ghij</p>')
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe('<p>ab<strong>cdef</strong>ghij</p>')
    }
  })

  test('d14 同じ範囲を太字と斜体: 食い違い → 2人とも R3 (1)、どちらの印も付かない', () => {
    for (const r of both(WR, (s, a, b) => [act(a, markOf(s, 2, 6, 'bold')), act(b, markOf(s, 2, 6, 'italic'))])) {
      expect(balanced(r.merged)).toBe(false)
      expect([r.ra, r.rb]).toEqual(['R3(1)', 'R3(1)'])
      expect(r.after).toBe(WR)
    }
  })

  test('d15 重なる範囲を太字と斜体: 同上', () => {
    for (const r of both(WR, (s, a, b) => [act(a, markOf(s, 2, 6, 'bold')), act(b, markOf(s, 4, 8, 'italic'))])) {
      expect(r.merged).toBe('<p>ab<strong>cd<em>ef</strong>gh</em>ij</p>')
      expect([r.ra, r.rb]).toEqual(['R3(1)', 'R3(1)'])
      expect(r.after).toBe(WR)
    }
  })

  test('d15b 入れ子になる範囲: 両方残る', () => {
    for (const r of both(WR, (s, a, b) => [act(a, markOf(s, 2, 8, 'bold')), act(b, markOf(s, 4, 6, 'italic'))])) {
      expect(r.after).toBe('<p>ab<strong>cd<em>ef</em>gh</strong>ij</p>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('d16 太字 ∥ 範囲の中・端に打つ、端をまたいで消す: 釣り合う。端の字は中か外（番号の順）', () => {
    const got = both(WR, (s, a, b) => {
      const m = act(a, markOf(s, 2, 6, 'bold'))
      const i = at(s, 'abc')
      put(
        b.doc,
        [
          { from: i + 2, to: i + 2, insert: 'X' },
          { from: i + 4, to: i + 4, insert: 'Y' },
          { from: i + 5, to: i + 7, insert: '' },
        ],
        'type',
      )
      return [m, null]
    })
    for (const r of got) {
      expect(balanced(r.after)).toBe(true)
      expect(r.ra).toBe('none')
      expect(r.after).toContain('cdYe</strong>')
    }
    expect(new Set(got.map((r) => r.after))).toEqual(
      new Set(['<p>ab<strong>XcdYe</strong>hij</p>', '<p>abX<strong>cdYe</strong>hij</p>']),
    )
  })

  test('d17・d17b 太字を外す ∥ 中に打つ／2人が外す', () => {
    const SB = '<p>ab<strong>cdef</strong>gh</p>'
    const un = (s: string) => planRemoveMark(s, an(s, '<p'), sel(s, 'cdef', 1), 'bold')
    for (const r of both(SB, (s, a, b) => {
      const m = act(a, un(s))
      typeAt(b, at(s, 'ef'), 'X')
      return [m, null]
    })) {
      expect(r.after).toBe('<p>abcdXefgh</p>')
      expect(r.ra).toBe('none')
    }
    for (const r of both(SB, (s, a, b) => [act(a, un(s)), act(b, un(s))])) {
      expect(r.after).toBe('<p>abcdefgh</p>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('e9 太字で包む ∥ その段落を消す: 空の <strong></strong> → R2 で消す', () => {
    for (const r of both(P4, (s, a, b) => {
      const m = act(a, markOf(s, 2, 4, 'bold'))
      cut(b, at(s, '<p>'), at(s, '<p>') + 13)
      return [m, null]
    })) {
      expect(r.merged).toBe('<div><strong></strong><p>z</p></div>')
      expect(r.ra).toBe('R2')
      expect(r.after).toBe('<div><p>z</p></div>')
    }
  })

  // レビューで見つけた形: 段落が li・blockquote・td の中にあっても、S が消えたら R2
  const NESTED_P: Array<[string, string, string]> = [
    [
      '<ul><li><p>abcdef</p></li><li>z</li></ul>',
      '<ul><li><strong></strong></li><li>z</li></ul>',
      '<ul><li></li><li>z</li></ul>',
    ],
    [
      '<blockquote><p>abcdef</p></blockquote><p>z</p>',
      '<blockquote><strong></strong></blockquote><p>z</p>',
      '<blockquote></blockquote><p>z</p>',
    ],
    [
      '<table><tr><td><p>abcdef</p></td><td>z</td></tr></table>',
      '<table><tr><td><strong></strong></td><td>z</td></tr></table>',
      '<table><tr><td></td><td>z</td></tr></table>',
    ],
  ]
  for (const [src, merged, after] of NESTED_P) {
    test(`e9 の形（${src.slice(0, src.indexOf('<p>'))} の中の段落）: R2 で消す`, () => {
      for (const r of both(src, (s, a, b) => {
        const m = act(a, markOf(s, 2, 4, 'bold'))
        cut(b, at(s, '<p>'), at(s, '<p>') + 13)
        return [m, null]
      })) {
        expect(r.merged).toBe(merged)
        expect(r.ra).toBe('R2')
        expect(r.after).toBe(after)
      }
    })
  }

  test('e9 の形でも、相手が段落をリストに変えただけ（字が残る）なら R2 にしない', () => {
    // 相手は <p>…</p> を <ul><li>…</li></ul> に。自分の <strong> の入った項目には S の文字が残る
    for (const r of both('<div><p>abcdef</p></div>', (s, a, b) => [
      act(a, markOf(s, 2, 4, 'bold')),
      act(b, toList(s)),
    ])) {
      expect(r.after).toContain('<strong>cd</strong>')
      expect([r.ra, r.rb]).not.toContain('R2')
    }
  })

  test('e10 同じ範囲を違う URL でリンク: <a> の中に <a> → 後ろの人が R1', () => {
    const link = (s: string, u: string) => planAddMark(s, an(s, '<p'), sel(s, 'abcdef', 2, 4), 'link', u)
    for (const r of both(PA, (s, a, b) => [
      act(a, link(s, 'https://a.example/')),
      act(b, link(s, 'https://b.example/')),
    ])) {
      expect(r.merged).toMatch(/^<p>ab<a href="[^"]+"><a href="[^"]+">cd<\/a><\/a>ef<\/p>$/)
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toMatch(/^<p>ab<a href="https:\/\/[ab]\.example\/">cd<\/a>ef<\/p>$/)
    }
  })

  test('f3（試し4）段落をリストに変える ∥ その段落を割る: 2人で後始末 → B は (1)、A は (2)、どちらも無かったことに', () => {
    for (const r of both(DP, (s, a, b) => [
      act(a, toList(s)),
      act(b, planSplitParagraph(s, an(s, '<p'), sel(s, 'abcdef', 3))),
    ])) {
      expect(r.merged).toBe('<div><ul><li>abc</p><p>def</li></ul></div>')
      expect([r.ra, r.rb]).toEqual(['R3(2)', 'R3(1)'])
      expect(r.after).toBe(DP)
    }
  })

  test('f3（試し4）B の画面だけが後始末: リストに変わった形で釣り合う', () => {
    for (const o of ORDERS) {
      const [a, b] = pair(DP, o[0], o[1])
      act(a, toList(DP))
      const mb = act(b, planSplitParagraph(DP, an(DP, '<p'), sel(DP, 'abcdef', 3)))
      sync(a, b)
      const r = cleanupOf(b, mb)
      runCleanup(b, r)
      expect(label(r)).toBe('R3(1)')
      expect(sync(a, b)).toBe('<div><ul><li>abcdef</li></ul></div>')
    }
  })

  test('d23 同じ画像の src を2人が替える: 属性を丸ごと入れ替え → src が2つ並ぶ。次に書く時に1つにまとめる', () => {
    const IMG = '<img src="attachment:00000000000000000000000000000000" alt="x">'
    const A = 'attachment:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const B = 'attachment:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const edit = (s: string, v: string) => {
      const p = planTagEdit(s, an(s, '<img'), { attrs: { src: v } })
      if (!p.ok) throw new Error(p.reason)
      return p.edits
    }
    for (const o of ORDERS) {
      const [a, b] = pair(IMG, o[0], o[1])
      put(a.doc, edit(IMG, A), OP)
      put(b.doc, edit(IMG, B), OP)
      const s = sync(a, b)
      expect(s.match(/ src="/g)?.length).toBe(2)
      expect(s).not.toContain(`${A}${B}`)
      expect(s).not.toContain(`${B}${A}`)
      // 次に書く時: 丸ごと入れ替えるので、重なった src は1つにまとまる
      const p = planTagEdit(s, an(s, '<img'), { attrs: { src: A } })
      if (!p.ok) throw new Error(p.reason)
      expect(p.next).toBe(`<img src="${A}" alt="x">`)
    }
  })

  test('g2b 改行を2人が同じ位置に: <br> が2つ、R1 に当てない', () => {
    const br = (s: string) => planInsertBreak(s, an(s, '<p'), sel(s, 'abcdef', 3))
    for (const r of both(PA, (s, a, b) => [act(a, br(s)), act(b, br(s))])) {
      expect(r.after).toBe('<p>abc<br><br>def</p>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('推測: 改行を消す ∥ その前後に打つ → 両方残る（実際も同じ）', () => {
    const BR = '<p>ab<br>cd</p>'
    for (const r of both(BR, (s, a, b) => {
      const m = act(a, planRemoveBreak(s, an(s, '<p'), sel(s, 'cd', 0), 'back'))
      typeAt(b, at(s, 'cd') + 1, 'Z')
      typeAt(b, at(s, 'ab') + 1, 'X')
      return [m, null]
    })) {
      expect(r.after).toBe('<p>aXbcZd</p>')
      expect(r.ra).toBe('none')
    }
  })

  test('推測: 段落を割る ∥ その段落を消す → 実際は R2（S が消えた）で、R3 (1) と同じ差', () => {
    for (const r of both(P4, (s, a, b) => {
      const m = act(a, planSplitParagraph(s, an(s, '<p'), sel(s, 'abcdef', 3)))
      cut(b, at(s, '<p>'), at(s, '<p>') + 13)
      return [m, null]
    })) {
      expect(balanced(r.merged)).toBe(false)
      expect(r.ra).toBe('R2')
      expect(r.after).toBe('<div><p>z</p></div>')
    }
  })
})

describe('10.6 表', () => {
  test('d18 同じ所に2人が行を足す: 2つ増える、R1 に当てない', () => {
    for (const r of both(TBL, (s, a, b) => [act(a, rowOf(s)), act(b, rowOf(s))])) {
      expect(r.after).toBe(
        '<table><tr><td>1</td><td>2</td></tr><tr><td></td><td></td></tr><tr><td></td><td></td></tr><tr><td>3</td><td>4</td></tr></table>',
      )
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('d19 同じ列の横に2人が列を足す: 2つ増え、全部の行で数が同じ', () => {
    for (const r of both(TBL, (s, a, b) => [act(a, colOf(s)), act(b, colOf(s))])) {
      expect(r.after).toBe(
        '<table><tr><td>1</td><td></td><td></td><td>2</td></tr><tr><td>3</td><td></td><td></td><td>4</td></tr></table>',
      )
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('d20（推測） 行を足す ∥ 列を足す: A の行だけ1つ少ない → R5 で足す（実際も同じ）', () => {
    for (const r of both(TBL, (s, a, b) => [act(a, rowOf(s)), act(b, colOf(s))])) {
      expect(r.merged).toContain('<tr><td></td><td></td></tr>')
      expect([r.ra, r.rb]).toEqual(['R5', 'none'])
      expect(r.after).toBe(
        '<table><tr><td>1</td><td></td><td>2</td></tr><tr><td></td><td></td><td></td></tr><tr><td>3</td><td></td><td>4</td></tr></table>',
      )
      const t = structNodes(r.after).findIndex((n) => n.name === 'table')
      expect(tableShape(r.after, structNodes(r.after), t).ok).toBe(true)
    }
  })

  test('d21 行を消す ∥ 列を足す: B のセルが行の外 → B が R2 で自分の塊を全部消す', () => {
    for (const r of both(TBL, (s, a, b) => [act(a, planRemoveRow(s, an(s, '<td', 2))), act(b, colOf(s))])) {
      expect(r.merged).toBe('<table><tr><td>1</td><td></td><td>2</td></tr><td></td></table>')
      expect([r.ra, r.rb]).toEqual(['none', 'R2'])
      expect(r.after).toBe('<table><tr><td>1</td><td>2</td></tr></table>')
    }
  })

  test('d22・e2 行を消す ∥ その行のセルに打つ: 字が表の直下 → R4 で取り消すと、セルの中に戻る', () => {
    for (const r of both(TBL, (s, a, b) => {
      const m = act(a, planRemoveRow(s, an(s, '<td', 2)))
      typeAt(b, at(s, '4') + 1, 'yy')
      typeAt(b, at(s, '3') + 1, 'xx')
      return [m, null]
    })) {
      expect(r.merged).toBe('<table><tr><td>1</td><td>2</td></tr>xxyy</table>')
      expect(r.ra).toBe('R4:undo')
      expect(r.after).toBe('<table><tr><td>1</td><td>2</td></tr><tr><td>3xx</td><td>4yy</td></tr></table>')
    }
  })

  test('e3 列を消す ∥ その列のセルに打つ: 字が行の直下 → R4 で戻る', () => {
    for (const r of both(TBL, (s, a, b) => {
      const m = act(a, planRemoveCol(s, an(s, '<td', 1)))
      typeAt(b, at(s, '4') + 1, 'zz')
      return [m, null]
    })) {
      expect(r.merged).toBe('<table><tr><td>1</td></tr><tr><td>3</td>zz</tr></table>')
      expect(r.ra).toBe('R4:undo')
      expect(r.after).toBe('<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4zz</td></tr></table>')
    }
  })

  test('推測: 列を消す ∥ 行を足す → B の行だけ1つ多い → R5 で自分の空のセルを消す（実際も同じ）', () => {
    for (const r of both(TBL, (s, a, b) => [act(a, planRemoveCol(s, an(s, '<td', 1))), act(b, rowOf(s))])) {
      expect(r.merged).toBe('<table><tr><td>1</td></tr><tr><td></td><td></td></tr><tr><td>3</td></tr></table>')
      expect([r.ra, r.rb]).toEqual(['none', 'R5'])
      expect(r.after).toBe('<table><tr><td>1</td></tr><tr><td></td></tr><tr><td>3</td></tr></table>')
    }
  })

  test('推測: 同じ行（列）を2人が消す → 1回消えるだけ（実際も同じ）', () => {
    for (const r of both(TBL, (s, a, b) => [
      act(a, planRemoveRow(s, an(s, '<td', 2))),
      act(b, planRemoveRow(s, an(s, '<td', 2))),
    ])) {
      expect(r.after).toBe('<table><tr><td>1</td><td>2</td></tr></table>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
    for (const r of both(TBL, (s, a, b) => [
      act(a, planRemoveCol(s, an(s, '<td', 1))),
      act(b, planRemoveCol(s, an(s, '<td', 1))),
    ])) {
      expect(r.after).toBe('<table><tr><td>1</td></tr><tr><td>3</td></tr></table>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })
})

describe('10.6 取り消し（8.5 の 8）', () => {
  /** A が操作 → 合わせる → B が打つ → 合わせる → A が取り消す。取り消しで崩れたら、すぐやり直す。 */
  function undoCase(src: string, plan: (s: string) => unknown, typeAtOf: (s: string) => number, text = 'new') {
    const out: Array<{ undone: string; broke: boolean; after: string }> = []
    for (const o of ORDERS) {
      const [a, b] = pair(src, o[0], o[1])
      act(a, ok(plan(src)))
      let s = sync(a, b)
      typeAt(b, typeAtOf(s), text)
      s = sync(a, b)
      a.um.undo()
      const undone = S(a.doc)
      const broke = undoBroke(s, undone)
      if (broke) a.um.redo()
      out.push({ undone, broke, after: sync(a, b) })
    }
    return out
  }

  test('u1 項目を足す → 新しい項目に打つ → 取り消す: 2つがつながり、字は残る', () => {
    for (const r of undoCase(
      LIST,
      (s) => planAddItem(s, an(s, '<li', 1), sel(s, 'abcdef', 6)),
      (s) => at(s, '<li></li>') + 4,
    )) {
      expect(r.broke).toBe(false)
      expect(r.after).toBe('<ul><li>P</li><li>abcdefnew</li><li>Y</li></ul>')
    }
  })

  test('u2 下げる → その項目に打つ → 取り消す: 元の段、字は残る', () => {
    for (const r of undoCase(
      LIST,
      (s) => indentOf(s, 1, 'abcdef'),
      (s) => at(s, 'abc'),
      'X',
    )) {
      expect(r.broke).toBe(false)
      expect(r.after).toBe('<ul><li>P</li><li>Xabcdef</li><li>Y</li></ul>')
    }
  })

  test('u3 太字 → 中に打つ → 取り消す: 太字が外れ、字は残る', () => {
    for (const r of undoCase(
      WR,
      (s) => markOf(s, 2, 6, 'bold'),
      (s) => at(s, 'cd') + 1,
      'X',
    )) {
      expect(r.broke).toBe(false)
      expect(r.after).toBe('<p>abcXdefghij</p>')
    }
  })

  test('u4・e4 行を足す → そのセルに打つ → 取り消す: 字が表の直下 → すぐやり直すと、字はセルの中', () => {
    for (const r of undoCase(TBL, rowOf, (s) => at(s, '<td></td>') + 4)) {
      expect(r.undone).toBe('<table><tr><td>1</td><td>2</td></tr>new<tr><td>3</td><td>4</td></tr></table>')
      expect(r.broke).toBe(true)
      expect(r.after).toBe(
        '<table><tr><td>1</td><td>2</td></tr><tr><td>new</td><td></td></tr><tr><td>3</td><td>4</td></tr></table>',
      )
    }
  })

  test('e5 列を足す → 新しいセルに打つ → 取り消す: 同上（やり直すと戻る）', () => {
    for (const r of undoCase(TBL, colOf, (s) => at(s, '<td></td>') + 4)) {
      expect(r.broke).toBe(true)
      expect(strayText(r.undone).length).toBe(1)
      expect(r.after).toBe(
        '<table><tr><td>1</td><td>new</td><td>2</td></tr><tr><td>3</td><td></td><td>4</td></tr></table>',
      )
    }
  })

  test('e6 表を足す → セルに打つ → 取り消す: 表が消え、字がスライドの一番外に残る（そのまま）', () => {
    for (const o of ORDERS) {
      const src = '<h1>t</h1>'
      const [a, b] = pair(src, o[0], o[1])
      put(a.doc, [{ from: src.length, to: src.length, insert: '<table><tr><td></td></tr></table>' }], OP)
      let s = sync(a, b)
      typeAt(b, at(s, '<td>') + 4, 'new')
      s = sync(a, b)
      a.um.undo()
      expect(undoBroke(s, S(a.doc))).toBe(false)
      expect(sync(a, b)).toBe('<h1>t</h1>new')
    }
  })
})

describe('10.6 打ちながらの書式・貼り付け（TJ-9d の関数）', () => {
  const boldRule = (s: string) => ruleAt(s, 'ab **cd**', 9)
  const listRule = (s: string) => ruleAt(s, '- abcdef', 2)

  test('f1 `**cd**` で太字 ∥ cd の中と、閉じの記号の直後に打つ: 中の字は太字の中、直後は番号の順', () => {
    const got = both(P1, (s, a, b) => {
      const m = act(a, boldRule(s))
      const i = at(s, '**cd**')
      typeAt(b, i + 6, 'Z')
      typeAt(b, i + 3, 'X')
      return [m, null]
    })
    for (const r of got) expect(r.ra).toBe('none')
    expect(new Set(got.map((r) => r.after))).toEqual(
      new Set(['<p>ab <strong>cXd</strong>Z</p>', '<p>ab <strong>cXdZ</strong></p>']),
    )
  })

  test('f1b 開きの記号の * と * の間に打つ: B の字は太字の前', () => {
    for (const r of both(P1, (s, a, b) => {
      const m = act(a, boldRule(s))
      typeAt(b, at(s, '**cd**') + 1, 'Q')
      return [m, null]
    })) {
      expect(r.after).toBe('<p>ab Q<strong>cd</strong></p>')
      expect(r.ra).toBe('none')
    }
  })

  test('f2 `- ` でリスト ∥ その段落に打つ: 字は項目の中', () => {
    for (const r of both(D2, (s, a, b) => {
      const m = act(a, listRule(s))
      typeAt(b, at(s, 'def'), 'X')
      return [m, null]
    })) {
      expect(r.after).toBe('<div><ul><li>abcXdef</li></ul></div>')
      expect(r.ra).toBe('none')
    }
  })

  test('f3 `- ` でリスト ∥ その段落を割る: A が戻すと `- ` の付いた段落に戻る', () => {
    for (const r of both(D2, (s, a, b) => [
      act(a, listRule(s)),
      act(b, planSplitParagraph(s, an(s, '<p'), sel(s, '- abcdef', 5))),
    ])) {
      expect(balanced(r.merged)).toBe(false)
      expect([r.ra, r.rb]).toEqual(['R3(2)', 'R3(1)'])
      expect(r.after).toBe(D2)
    }
  })

  test('f8 `- ` でリスト ∥ 頭の字を太字: どの順も項目の中に太字（決め 3 の差。前は片方の順で崩れて両方戻った）', () => {
    for (const r of both(D2, (s, a, b) => [
      act(a, listRule(s)),
      act(b, planAddMark(s, an(s, '<p'), sel(s, '- abcdef', 2, 5), 'bold')),
    ])) {
      expect(r.merged).toBe('<div><ul><li><strong>abc</strong>def</li></ul></div>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('f9 打って太字 ∥ その段落を消す: 空の <strong></strong> → R2 で消す', () => {
    for (const r of both(P9, (s, a, b) => {
      const m = act(a, boldRule(s))
      cut(b, at(s, '<p>ab'), at(s, '<p>ab') + 16)
      return [m, null]
    })) {
      expect(r.merged).toBe('<div><strong></strong><p>z</p></div>')
      expect(r.ra).toBe('R2')
      expect(r.after).toBe('<div><p>z</p></div>')
    }
  })

  for (const [src, merged] of [
    ['<ul><li><p>ab **cd**</p></li><li>z</li></ul>', '<ul><li><strong></strong></li><li>z</li></ul>'],
    ['<blockquote><p>ab **cd**</p></blockquote><p>z</p>', '<blockquote><strong></strong></blockquote><p>z</p>'],
    [
      '<table><tr><td><p>ab **cd**</p></td><td>z</td></tr></table>',
      '<table><tr><td><strong></strong></td><td>z</td></tr></table>',
    ],
  ] as const) {
    test(`f9 の形（${src.slice(0, src.indexOf('<p>'))} の中の段落）: R2 で消す`, () => {
      for (const r of both(src, (s, a, b) => {
        const m = act(a, boldRule(s))
        cut(b, at(s, '<p>ab'), at(s, '<p>ab') + 16)
        return [m, null]
      })) {
        expect(r.merged).toBe(merged)
        expect(r.ra).toBe('R2')
        expect(r.after).toBe(merged.replace('<strong></strong>', ''))
      }
    })
  }

  test('f4 段落の途中に3つの段落を貼る ∥ その段落を消す: 崩れ → R3 (1) で貼った物を消す', () => {
    for (const r of both(P4, (s, a, b) => {
      const m = act(a, pasteAt(s, paras('X', 'Y', 'W')))
      cut(b, at(s, '<p>'), at(s, '<p>') + 13)
      return [m, null]
    })) {
      expect(balanced(r.merged)).toBe(false)
      expect(r.ra).toBe('R3(1)')
      expect(r.after).toBe('<div><p>z</p></div>')
    }
  })

  test('f5 太字つきの文字を貼る ∥ 同じ位置に打つ: 両方残る（順は番号で）', () => {
    const got = both(P4, (s, a, b) => {
      const m = act(a, pasteAt(s, [{ k: 'p', inl: [{ t: 'x' }, { t: 'y', b: true }] }]))
      typeAt(b, at(s, 'def'), 'Q')
      return [m, null]
    })
    for (const r of got) expect(r.ra).toBe('none')
    expect(new Set(got.map((r) => r.after))).toEqual(
      new Set([
        '<div><p>abcx<strong>y</strong>Qdef</p><p>z</p></div>',
        '<div><p>abcQx<strong>y</strong>def</p><p>z</p></div>',
      ]),
    )
  })

  test('段落を全部選んで貼る ∥ その段落をリストに: 貼った字を消さない（R2 にしない。決め 3 でどの順も項目の中）', () => {
    const got = both(DP, (s, a, b) => [
      act(a, planPaste(s, an(s, '<p'), sel(s, 'abcdef', 0, 6), paras('hello'))),
      act(b, toList(s)),
    ])
    for (const r of got) {
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
      expect(r.after).toContain('hello')
    }
    // 決め 3 の差（タグの内側だけに書く）で、どの順も項目の中に入る（前は片方の順で ul の直下に出た）
    expect(got.map((r) => r.after)).toEqual([
      '<div><ul><li>hello</li></ul></div>',
      '<div><ul><li>hello</li></ul></div>',
    ])
  })

  test('空の段落に貼る ∥ その段落をリストに: 貼った字は項目の中（決め 3。前はどちらの順も ul の直下で、空の項目が残った）', () => {
    const E = '<div><p></p></div>'
    const got = both(E, (s, a, b) => [
      act(a, planPaste(s, an(s, '<p'), sel(s, '', 0), paras('hello'))),
      act(b, planParagraphToList(s, an(s, '<p'), sel(s, '', 0), 'ul')),
    ])
    for (const r of got) expect([r.ra, r.rb]).toEqual(['none', 'none'])
    expect(got.map((r) => r.after)).toEqual([
      '<div><ul><li>hello</li></ul></div>',
      '<div><ul><li>hello</li></ul></div>',
    ])
  })

  test('f6 2人が同じ位置に3つずつ段落を貼る: 釣り合い、まん中がつながる。R1 に当てない', () => {
    const got = both(P4, (s, a, b) => [
      act(a, pasteAt(s, paras('A1', 'A2', 'A3'))),
      act(b, pasteAt(s, paras('B1', 'B2', 'B3'))),
    ])
    for (const r of got) {
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
      expect(balanced(r.after)).toBe(true)
    }
    expect(new Set(got.map((r) => r.after))).toEqual(
      new Set([
        '<div><p>abcA1</p><p>A2</p><p>A3B1</p><p>B2</p><p>B3def</p><p>z</p></div>',
        '<div><p>abcB1</p><p>B2</p><p>B3A1</p><p>A2</p><p>A3def</p><p>z</p></div>',
      ]),
    )
  })

  test('f7 項目の途中に2行を貼る ∥ その項目を下げる: 割れた2つとも2段め', () => {
    for (const r of both(LIST, (s, a, b) => [
      act(a, pasteAt(s, paras('X', 'W'), 'abcdef', 3, '<li>abc')),
      act(b, indentOf(s, 1, 'abcdef')),
    ])) {
      expect(r.after).toBe('<ul><li>P<ul><li>abcX</li><li>Wdef</li></ul></li><li>Y</li></ul>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  const withLists: PasteBlock[] = [
    { k: 'li', inl: [{ t: 'L1' }] },
    { k: 'p', inl: [{ t: 'M' }] },
    { k: 'li', inl: [{ t: 'L2' }] },
  ]

  test('推測: 段落の前後にリストを入れる貼り付け（③）∥ その段落を消す → R3 (1)（実際も同じ）', () => {
    for (const r of both(P4, (s, a, b) => {
      const m = act(a, pasteAt(s, withLists))
      cut(b, at(s, '<p>'), at(s, '<p>') + 13)
      return [m, null]
    })) {
      expect(balanced(r.merged)).toBe(false)
      expect(r.ra).toBe('R3(1)')
      expect(r.after).toBe('<div><p>z</p></div>')
    }
  })

  test('推測: 同じ貼り付け（③）∥ その段落を割る → 実際は崩れず、後始末も無い（推測と違う）', () => {
    for (const off of [1, 3, 5]) {
      for (const r of both(P4, (s, a, b) => [
        act(a, pasteAt(s, withLists)),
        act(b, planSplitParagraph(s, an(s, '<p'), sel(s, 'abcdef', off))),
      ])) {
        expect(balanced(r.merged)).toBe(true)
        expect([r.ra, r.rb]).toEqual(['none', 'none'])
        expect(r.after).toContain('<ul><li>L1</li></ul><p>M</p><ul><li>L2</li></ul>')
      }
    }
  })

  test('推測: URL と空白でリンク ∥ その語の中に打つ → d16 と同じ形（実際も、釣り合って後始末なし）', () => {
    const PU = '<p>see https://ex.com/ab </p>'
    for (const r of both(PU, (s, a, b) => {
      const m = act(a, ruleAt(s, 'see https', 22))
      typeAt(b, at(s, '/ab') + 2, 'Q')
      return [m, null]
    })) {
      expect(r.after).toBe('<p>see <a href="https://ex.com/ab">https://ex.com/aQb</a> </p>')
      expect(r.ra).toBe('none')
    }
  })
})

describe('10.6 二重（R1）を見る操作・見ない操作（g の表）', () => {
  test('g1 2人が同じ段落をリストに変える（板）: <ul><liul><li>（決め 3 の差。組で二重を見る）→ 後ろの人が R1、リスト1つ', () => {
    for (const r of both(DP, (s, a, b) => [act(a, toList(s)), act(b, toList(s))])) {
      expect(r.merged).toBe('<div><ul><liul><li>abcdef</li></ulli></ul></div>')
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe('<div><ul><li>abcdef</li></ul></div>')
    }
  })

  test('g1b `- ` でリスト ∥ 板でリスト: 一番前の塊で後ろを決め、リスト1つ（記号は消えたまま）', () => {
    for (const r of both(D2, (s, a, b) => [act(a, ruleAt(s, '- abcdef', 2)), act(b, toList(s, '- abcdef'))])) {
      expect(r.merged).toBe('<div><ul><liul><li>abcdef</li></ulli></ul></div>')
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe('<div><ul><li>abcdef</li></ul></div>')
    }
  })

  test('g4 `**cd**` で太字 ∥ cd を選んで太字: <strong> が二重 → 後ろの人が R1', () => {
    for (const r of both(P1, (s, a, b) => [
      act(a, ruleAt(s, 'ab **cd**', 9)),
      act(b, planAddMark(s, an(s, '<p'), sel(s, 'cd', 0, 2), 'bold')),
    ])) {
      expect(r.merged).toBe('<p>ab <strong><strong>cd</strong></strong></p>')
      expect([r.ra, r.rb].sort()).toEqual(['R1', 'wait'])
      expect(r.after).toBe('<p>ab <strong>cd</strong></p>')
    }
  })

  test('g2 d1 に R1 を当てると、空の項目が1つに減る → だから add_item には当てない', () => {
    const src = '<ul><li>abc</li></ul>'
    const add = (s: string) => planAddItem(s, an(s, '<li'), sel(s, 'abc', 3))
    for (const o of ORDERS) {
      const [a, b] = pair(src, o[0], o[1])
      const ma = act(a, add(src))
      const mb = act(b, add(src))
      const merged = sync(a, b)
      expect(merged).toBe('<ul><li>abc</li><li></li><li></li></ul>')
      // 決まりどおり（当てない）
      expect(label(cleanupOf(a, ma))).toBe('none')
      expect(label(cleanupOf(b, mb))).toBe('none')
      // もし当てたら（印の操作のふりをさせる）: 後ろの人が消して、空の項目が1つに減る
      const ra = cleanupPlan({ ...inputOf(a, ma), op: 'mark' })
      const rb = cleanupPlan({ ...inputOf(b, mb), op: 'mark' })
      runCleanup(a, ra)
      runCleanup(b, rb)
      expect([label(ra), label(rb)].sort()).toEqual(['R1', 'wait'])
      expect(sync(a, b)).toBe('<ul><li>abc</li><li></li></ul>')
    }
  })

  test('g2c 段落を2人が同じ位置で割る: 間に空の段落、R1 に当てない', () => {
    const split = (s: string) => planSplitParagraph(s, an(s, '<p'), sel(s, 'abcdef', 3))
    for (const r of both(DP, (s, a, b) => [act(a, split(s)), act(b, split(s))])) {
      expect(r.after).toBe('<div><p>abc</p><p></p><p>def</p></div>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  test('g8 g1b で、後ろの人が後始末の前に閉じた: 前の人は消さない（二重が残る）', () => {
    for (const o of ORDERS) {
      const [a, b] = pair(D2, o[0], o[1])
      const ma = act(a, ruleAt(D2, '- abcdef', 2))
      const mb = act(b, toList(D2, '- abcdef'))
      sync(a, b)
      const ra = cleanupOf(a, ma)
      const rb = cleanupOf(b, mb)
      const front = label(ra) === 'wait' ? { side: a, r: ra } : { side: b, r: rb }
      expect([label(ra), label(rb)].sort()).toEqual(['R1', 'wait'])
      runCleanup(front.side, front.r)
      expect(sync(a, b)).toBe('<div><ul><liul><li>abcdef</li></ulli></ul></div>')
    }
  })
})

describe('8.5 の 9 の決め 3（段落をリストに変える差を、タグの内側だけに書く）', () => {
  const color = (s: string) => {
    const p = planTagEdit(s, an(s, '<p'), { style: { color: '#ff0000' } })
    if (!p.ok) throw new Error(p.reason)
    return p.edits
  }

  test('差の形: 名前を入れ替え、`><li` を古い `>` の前に、閉じの名前を `li></ul` に', () => {
    const p = ok(
      planParagraphToList(
        '<p class="x">ab</p>',
        an('<p class="x">ab</p>', '<p'),
        sel('<p class="x">ab</p>', 'ab', 0),
        'ol',
      ),
    )
    expect(p.edits).toEqual([
      { from: 1, to: 2, insert: 'ol' },
      { from: 12, to: 12, insert: '><li' },
      { from: 17, to: 18, insert: 'li></ol' },
    ])
    expect(p.next).toBe('<ol class="x"><li>ab</li></ol>')
  })

  for (const [name, f] of [
    ['末に打つ', (s: string, b: Side) => typeAt(b, at(s, '</p>'), 'X')],
    ['頭に打つ', (s: string, b: Side) => typeAt(b, at(s, 'abc'), 'X')],
  ] as const) {
    test(`リストに ∥ ${name}: どの順も項目の中（前は片方の順で ul の直下に出た）`, () => {
      for (const r of both(DP, (s, a, b) => {
        const m = act(a, toList(s))
        f(s, b)
        return [m, null]
      })) {
        expect(r.after).toMatch(/^<div><ul><li>(Xabcdef|abcdefX)<\/li><\/ul><\/div>$/)
        expect(strayText(r.after)).toEqual([])
        expect(r.ra).toBe('none')
      }
    })
  }

  test('隣の段落を2人が同時にリストに: リストが2つ並ぶ', () => {
    const D = '<div><p>ab</p><p>cd</p></div>'
    for (const r of both(D, (s, a, b) => [
      act(a, planParagraphToList(s, an(s, '<p', 0), sel(s, 'ab', 0), 'ul')),
      act(b, planParagraphToList(s, an(s, '<p', 1), sel(s, 'cd', 0), 'ul')),
    ])) {
      expect(r.after).toBe('<div><ul><li>ab</li></ul><ul><li>cd</li></ul></div>')
      expect([r.ra, r.rb]).toEqual(['none', 'none'])
    }
  })

  for (const [name, mk] of [
    ['板', (s: string) => toList(s, s.includes('- ') ? '- abcdef' : 'abcdef')],
    ['`- `', (s: string) => ruleAt(s, '- abcdef', 2)],
  ] as const) {
    test(`段落をタグごと切り取る ∥ リストに（${name}）: 字の屑 → R2 で消す`, () => {
      const src = name === '板' ? DP : D2
      for (const r of both(src, (s, a, b) => {
        const m = act(a, mk(s))
        cut(b, at(s, '<p>'), at(s, '</div>'))
        return [m, null]
      })) {
        expect(r.merged).toBe('<div>ul><lili></ul</div>')
        expect(r.ra).toBe('R2')
        expect(r.after).toBe('<div></div>')
      }
    })
  }

  test('箇条書きに ∥ 番号つきに: 後ろの人の R2 で1つ（前の人は R3 で触らない）', () => {
    const got = both(DP, (s, a, b) => [
      act(a, toList(s)),
      act(b, planParagraphToList(s, an(s, '<p'), sel(s, 'abcdef', 0), 'ol')),
    ])
    expect(got.map((r) => r.merged)).toEqual([
      '<div><ul><liol><li>abcdef</li></ulli></ol></div>',
      '<div><ol><liul><li>abcdef</li></olli></ul></div>',
    ])
    expect(got.map((r) => [r.ra, r.rb])).toEqual([
      ['R3:leave', 'R2'],
      ['R2', 'R3:leave'],
    ])
    expect(got.map((r) => r.after)).toEqual([
      '<div><ul><li>abcdef</li></ul></div>',
      '<div><ol><li>abcdef</li></ol></div>',
    ])
  })

  test('最初の確かめ 4（今の書く順＝消してから入れる）: 色 ∥ リストに、片方の順でタグが壊れ、リストにした人の R3 が戻す（色は残る）', () => {
    const got = both(DP, (s, a, b) => {
      const m = act(a, toList(s))
      put(b.doc, color(s), OP)
      return [m, null]
    })
    expect(got.map((r) => r.merged)).toEqual([
      '<div><ul><li style="color: #ff0000;">abcdef</li></ul></div>',
      '<div>< style="color: #ff0000;"ul><li>abcdef</li></ul></div>',
    ])
    expect(got.map((r) => r.ra)).toEqual(['none', 'R3(2)'])
    expect(got[1]!.after).toBe('<div><p style="color: #ff0000;">abcdef</p></div>')
  })
})
