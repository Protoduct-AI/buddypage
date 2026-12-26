// 後始末（SPEC_slides_ext_v03 8.5 の 8・9）の、位置だけで決める部分。Yjs で2人を動かす場合は html-struct-yjs.test.ts。

import { describe, expect, test } from 'bun:test'
import { brokenCount, type CleanupInput, cleanupPlan, rememberPlan, strayText, undoBroke } from './html-struct-cleanup'
import { planAddMark, planAddRow } from './html-struct'
import { anchorAt as an, selIn as sel } from './struct-yjs'

describe('崩れの数・置けない所の字', () => {
  test('brokenCount', () => {
    expect(brokenCount('<ul><li>a</li></ul>')).toBe(0)
    expect(brokenCount('<ul><li>a</ul>')).toBeGreaterThan(0)
    expect(brokenCount('<p>ab<strong>cd<em>ef</strong>gh</em>ij</p>')).toBeGreaterThan(0)
    expect(brokenCount('<p>a<br>b<img src="x"></p>')).toBe(0)
  })

  test('strayText: table・tr・ul・ol の直下の、空白でない字だけ', () => {
    expect(strayText('<table><tr><td>1</td></tr>x </table><ul> <li>a</li>y</ul>')).toEqual([
      { start: 26, end: 28 },
      { start: 51, end: 52 },
    ])
    expect(strayText('<table>\n  <tr><td>1</td></tr>\n</table>')).toEqual([])
    expect(strayText('<ol><li>a</li></ol>z')).toEqual([])
  })

  test('undoBroke: 取り消しで、前に無かった崩れか、置けない所の字ができた', () => {
    expect(undoBroke('<ul><li>a</li></ul>', '<ul>z<li>a</li></ul>')).toBe(true)
    expect(undoBroke('<ul><li>a</li></ul>', '<ul><li>a</ul>')).toBe(true)
    expect(undoBroke('<p>a</p>', '<p>ab</p>')).toBe(false)
    // 前からあった物は数えない
    expect(undoBroke('<ul>z<li>a</li></ul>', '<ul>z<li>ab</li></ul>')).toBe(false)
  })
})

describe('cleanupPlan（1人の位置で）', () => {
  const W = '<p>abcdefgh</p>'
  const plan = planAddMark(W, an(W, '<p'), sel(W, 'abcdefgh', 2, 4), 'bold')
  if (!plan.ok) throw new Error(plan.reason)
  const mem = rememberPlan(plan)
  const base: CleanupInput = {
    src: plan.next,
    op: plan.op,
    pieces: mem.pieces,
    removed: [],
    scope: { head: mem.scope.head, name: mem.scope.name },
    base: mem.base,
    topOfUndo: true,
  }

  test('相手の直しが無ければ、何もしない', () => {
    expect(cleanupPlan(base)).toEqual({ kind: 'none' })
  })

  test('塊の位置が読めなければ、触らず案内（R3:leave）', () => {
    const r = cleanupPlan({
      ...base,
      src: '<p>ab<strong>cd</p>',
      pieces: [{ head: null, tail: null, text: '<strong>' }],
    })
    expect(r).toEqual({ kind: 'leave', rule: 'R3' })
  })

  test('相手だけが作った崩れ（自分の塊を消しても残る）では、自分は動かない', () => {
    expect(cleanupPlan({ ...base, src: '<p>ab<strong>cd</strong>ef<em>g</p>' })).toEqual({ kind: 'none' })
    // ほかの段落の、閉じていない <p>（レビューの probe）
    const src = '<div><p>ab<strong>cd</strong>ef</p><p>zz</div>'
    const pieces = [
      { head: 10, tail: 17, text: '<strong>' },
      { head: 20, tail: 28, text: '</strong>' },
    ]
    for (const x of pieces) expect(src.slice(x.head, x.tail + 1)).toBe(x.text)
    expect(cleanupPlan({ ...base, src, pieces })).toEqual({ kind: 'none' })
  })

  test('R2: 字を持つ塊は、文字を持つ塊の中にあれば消さない（空の段落に貼る ∥ 相手がリストに変える）', () => {
    const one = (src: string, op: CleanupInput['op'], text: string, removed: CleanupInput['removed'] = []) => {
      const h = src.indexOf(text)
      return cleanupPlan({
        src,
        op,
        pieces: [{ head: h, tail: h + text.length - 1, text }],
        removed,
        scope: { head: null, name: 'p' },
        base: 0,
        topOfUndo: true,
      })
    }
    // 仕様設計の試し（trial6）の 1〜3: 前は R2 で貼った字を消し、空の項目が残っていた
    expect(one('<div><ul><li>hello</li></ul></div>', 'paste', 'hello')).toEqual({ kind: 'none' })
    expect(one('<div><ul><li>hello</li></ul></div>', 'paste_replace', 'hello', [{ at: 12, text: 'abc' }])).toEqual({
      kind: 'none',
    })
    expect(one('<div><ul><li><strong>hi</strong></li></ul></div>', 'paste', '<strong>hi</strong>')).toEqual({
      kind: 'none',
    })
    // 「どの塊の中にも無い」の枝は今のまま: 字が div の直下に残れば消す
    expect(one('<div>hello</div>', 'paste', 'hello')).toMatchObject({ kind: 'edits', rule: 'R2', next: '<div></div>' })
    // タグだけの塊は今のまま（e9 の形: 太字で包む ∥ 段落が消えた）
    const src = '<div><strong></strong></div>'
    expect(
      cleanupPlan({
        src,
        op: 'mark',
        pieces: [
          { head: 5, tail: 12, text: '<strong>' },
          { head: 13, tail: 21, text: '</strong>' },
        ],
        removed: [],
        scope: { head: null, name: 'p' },
        base: 0,
        topOfUndo: true,
      }),
    ).toMatchObject({ kind: 'edits', rule: 'R2', next: '<div></div>' })
  })

  test('塊の文字が今の位置の文字と違えば、その塊は消さない（相手の字を消さない）', () => {
    const src = '<p>ab<strong>cdXX</p>'
    const r = cleanupPlan({
      ...base,
      src,
      pieces: [
        { head: 5, tail: 12, text: '<strong>' },
        { head: 15, tail: 18, text: '</strong>' },
      ],
    })
    expect(r).toEqual({
      kind: 'edits',
      rule: 'R3',
      step: 1,
      edits: [{ from: 5, to: 13, insert: '' }],
      next: '<p>abcdXX</p>',
    })
  })

  test('rememberPlan: 塊の末尾は最後の字', () => {
    const p = planAddRow('<table><tr><td>1</td></tr></table>', an('<table><tr><td>1</td></tr></table>', '<td'), 'below')
    if (!p.ok) throw new Error(p.reason)
    const m = rememberPlan(p)
    for (const x of m.pieces) expect(p.next.slice(x.head, x.tail + 1)).toBe(x.text)
    expect(m.base).toBe(0)
  })
})
