// 打ちながらの書式（8.5 の 10）と貼り付け（8.5 の 11）の純粋な関数。画面に付けるのは TJ-9d。

import { describe, expect, test } from 'bun:test'
// 枠の読み手（中身のオリジン）は、枠の読み → 本体の確かめの組で試す（読み手そのものの表は packages/content/test/paste-read.test.ts）
import { PASTE_READ_LIMITS, readClipboard } from '../../content/src/slide/paste-read'
import { PASTE_LIMITS, type PasteBlock, pasteTextRules, planPaste, planRule, validatePaste } from './html-paste'
import { isBalanced } from './html-struct'
import { anchorAt as an, selIn as sel } from './struct-yjs'

const good = {
  type: 'paste',
  seq: 1,
  plain: false,
  lossy: false,
  over: false,
  blocks: [{ k: 'p', inl: [{ t: 'a' }, { t: 'b', b: true, a: 'https://ex.com' }] }],
}
const why = (x: unknown) => {
  const r = validatePaste(x)
  return r.ok ? 'ok' : r.why
}

describe('validatePaste（J18: 枠から来た中身を信用しない）', () => {
  test('よい形は通り、リンクは直した形になる', () => {
    const r = validatePaste(good)
    expect(r).toEqual({
      ok: true,
      over: false,
      plain: false,
      lossy: false,
      blocks: [{ k: 'p', inl: [{ t: 'a' }, { t: 'b', b: true, a: 'https://ex.com/' }] }],
    })
  })

  test('知らない鍵・型違い・数の外れは、知らせごと捨てる', () => {
    expect(why(null)).toBe('shape')
    expect(why([])).toBe('shape')
    expect(why({ ...good, extra: 1 })).toBe('key')
    expect(why({ ...good, type: 'other' })).toBe('type')
    expect(why({ ...good, plain: 'no' })).toBe('flag')
    expect(why({ ...good, blocks: 'x' })).toBe('blocks')
    expect(why({ ...good, blocks: [] })).toBe('blocks_count')
    expect(why({ ...good, over: true })).toBe('over_blocks')
    expect(why({ ...good, blocks: [{ k: 'h1', inl: [] }] })).toBe('block_k')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [], x: 1 }] })).toBe('block_key')
    expect(why({ ...good, blocks: [{ k: 'li', lvl: 3, inl: [{ t: 'x' }] }] })).toBe('block_lvl')
    expect(why({ ...good, blocks: [{ k: 'li', ord: 'yes', inl: [{ t: 'x' }] }] })).toBe('block_ord')
    expect(why({ ...good, blocks: [{ k: 'p', lvl: 1, inl: [{ t: 'x' }] }] })).toBe('block_p_list')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ t: '' }] }] })).toBe('inline_t')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ t: 1 }] }] })).toBe('inline_t')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ t: 'x', b: 1 }] }] })).toBe('inline_b')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ t: 'x', style: 'x' }] }] })).toBe('inline_key')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ br: true, t: 'x' }] }] })).toBe('inline_br')
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ t: 'x', a: 5 }] }] })).toBe('inline_a')
    // プロトタイプを持ち込む形
    expect(
      why(
        JSON.parse('{"plain":false,"lossy":false,"over":false,"blocks":[{"k":"p","inl":[{"t":"x"}],"__proto__":{}}]}'),
      ),
    ).toBe('block_key')
    expect(why(Object.create({ plain: false }))).toBe('shape')
  })

  test('長すぎ・多すぎ', () => {
    expect(why({ ...good, blocks: [{ k: 'p', inl: [{ t: 'x'.repeat(PASTE_LIMITS.chars + 1) }] }] })).toBe('chars')
    expect(
      why({ ...good, blocks: Array.from({ length: PASTE_LIMITS.blocks + 1 }, () => ({ k: 'p', inl: [{ t: 'x' }] })) }),
    ).toBe('blocks_count')
    expect(
      why({ ...good, blocks: [{ k: 'p', inl: Array.from({ length: PASTE_LIMITS.inlines + 1 }, () => ({ t: 'x' })) }] }),
    ).toBe('block_inl')
  })

  test('a の javascript: などは、その印だけ落として lossy', () => {
    for (const a of [
      'javascript:alert(1)',
      'data:text/html,x',
      'https://u:p@example.com/',
      `https://ex.com/${'a'.repeat(2100)}`,
    ]) {
      const r = validatePaste({ ...good, blocks: [{ k: 'p', inl: [{ t: 'x', a }] }] })
      expect(r).toEqual({ ok: true, over: false, plain: false, lossy: true, blocks: [{ k: 'p', inl: [{ t: 'x' }] }] })
    }
  })

  test('制御の字は空白に。タグの形の字は字のまま', () => {
    const r = validatePaste({ ...good, blocks: [{ k: 'p', inl: [{ t: 'a\tb\u0000<script>' }] }] })
    expect(r.ok && !r.over && r.blocks[0]!.inl[0]).toEqual({ t: 'a b <script>' })
  })
})

describe('planPaste', () => {
  const P = '<p>abcdef</p>'
  const at = (blocks: PasteBlock[], s = P, f = 3, t = f, opts?: { rules?: boolean }) =>
    planPaste(
      s,
      an(s, s.startsWith('<ul') ? '<li' : '<p'),
      sel(s, s.startsWith('<ul') ? 'abc' : 'abcdef', f, t),
      blocks,
      opts,
    )
  const next = (r: ReturnType<typeof at>) => {
    if (!r.ok) throw new Error(r.reason)
    expect(isBalanced(r.next)).toBe(true)
    return r.next
  }

  test('タグの形の字を入れても、字のまま（参照になる）', () => {
    expect(next(at([{ k: 'p', inl: [{ t: '<script>alert(1)</script>' }, { t: '&amp;', b: true }] }]))).toBe(
      '<p>abc&lt;script>alert(1)&lt;/script><strong>&amp;amp;</strong>def</p>',
    )
  })

  test('貼った文字の決まり（rules）を当てる・当てない', () => {
    const b: PasteBlock[] = [{ k: 'p', inl: [{ t: 'x **b** y https://ex.com/z' }] }]
    expect(next(at(b))).toBe('<p>abcx <strong>b</strong> y <a href="https://ex.com/z">https://ex.com/z</a>def</p>')
    expect(next(at(b, P, 3, 3, { rules: false }))).toBe('<p>abcx **b** y https://ex.com/zdef</p>')
  })

  test('選びに幅があれば、消して入れる（paste_replace）', () => {
    const r = at([{ k: 'p', inl: [{ t: 'Z' }] }], P, 1, 4)
    expect(r.ok && r.op).toBe('paste_replace')
    expect(next(r)).toBe('<p>aZef</p>')
  })

  test('段落を3つ、項目の中に貼る', () => {
    const r = at(
      [
        { k: 'p', inl: [{ t: 'X' }] },
        { k: 'p', inl: [{ t: 'Y' }] },
      ],
      '<ul><li>abc</li></ul>',
      1,
    )
    expect(next(r)).toBe('<ul><li>aX</li><li>Ybc</li></ul>')
  })

  test('すでにリンクの中に貼ると、貼る側のリンクは落として lossy', () => {
    const A = '<p><a href="https://ex.com/">abcdef</a></p>'
    const r = planPaste(A, an(A, '<p'), sel(A, 'abcdef', 3), [{ k: 'p', inl: [{ t: 'L', a: 'https://b.example/' }] }])
    expect(r.ok && { next: r.next, lossy: r.lossy }).toEqual({
      next: '<p><a href="https://ex.com/">abcLdef</a></p>',
      lossy: true,
    })
  })

  test('リストだけを空の段落に貼ると、空の <p></p> は残らない', () => {
    const E = '<div><p></p></div>'
    const r = planPaste(E, an(E, '<p'), { run: 0, from: 0, to: 0 }, [{ k: 'li', inl: [{ t: 'L' }] }])
    expect(r.ok && r.next).not.toContain('<p></p>')
  })
})

describe('planRule（打ちながらの書式）', () => {
  const rule = (s: string, text: string, off: number) => planRule(s, an(s, '<p'), sel(s, text, off))
  const nx = (r: ReturnType<typeof rule>) => (r.ok ? r.next : r.reason)
  test('リスト・印・リンク', () => {
    expect(nx(rule('<div><p>- ab</p></div>', '- ab', 2))).toBe('<div><ul><li>ab</li></ul></div>')
    expect(nx(rule('<p>1. ab</p>', '1. ab', 3))).toBe('<ol><li>ab</li></ol>')
    expect(nx(rule('<p>ab **cd**</p>', 'ab **cd**', 9))).toBe('<p>ab <strong>cd</strong></p>')
    expect(nx(rule('<p>a *x*</p>', 'a *x*', 5))).toBe('<p>a <em>x</em></p>')
    expect(nx(rule('<p>a `x`</p>', 'a `x`', 5))).toBe('<p>a <code>x</code></p>')
    expect(nx(rule('<p>see https://ex.com/ab </p>', 'see https', 22))).toBe(
      '<p>see <a href="https://ex.com/ab">https://ex.com/ab</a> </p>',
    )
  })
  test('当たらない・決まりを通らない', () => {
    expect(nx(rule('<p>a x</p>', 'a x', 3))).toBe('none')
    expect(nx(rule('<p>see javascript:alert(1) </p>', 'see java', 24))).toBe('none')
    expect(nx(rule('<p>see https://u:p@example.com/ </p>', 'see https', 28))).toBe('none')
    expect(nx(rule('<p>a<code>b **cd**</code></p>', 'b **cd**', 8))).toBe('none')
  })
})

describe('pasteTextRules・readClipboard', () => {
  test('c の付いた字には当てない', () => {
    expect(pasteTextRules([{ k: 'p', inl: [{ t: 'a **b** _c_ `d` https://ex.com/ e' }] }])).toEqual([
      {
        k: 'p',
        inl: [
          { t: 'a ' },
          { t: 'b', b: true },
          { t: ' ' },
          { t: 'c', i: true },
          { t: ' ' },
          { t: 'd', c: true },
          { t: ' ' },
          { t: 'https://ex.com/', a: 'https://ex.com/' },
          { t: ' e' },
        ],
      },
    ])
    expect(pasteTextRules([{ k: 'p', inl: [{ t: '`**x**`', c: true }] }])).toEqual([
      { k: 'p', inl: [{ t: '`**x**`', c: true }] },
    ])
  })

  test('HTML から: 印・リスト（3段めは2段に）・危ないリンクは落とす・script は読まない', () => {
    const r = readClipboard(
      '<html><body><!--StartFragment--><p>a <b>bo</b> <a href="javascript:x">j</a><script>x</script></p><ul><li>i<ul><li>ii<ul><li>iii</li></ul></li></ul></li></ul><!--EndFragment--></body></html>',
      'a bo j',
    )
    expect(r).toEqual({
      plain: false,
      lossy: true,
      over: false,
      blocks: [
        { k: 'p', inl: [{ t: 'a ' }, { t: 'bo', b: true }, { t: ' j' }] },
        { k: 'li', lvl: 1, ord: false, inl: [{ t: 'i' }] },
        { k: 'li', lvl: 2, ord: false, inl: [{ t: 'ii' }] },
        { k: 'li', lvl: 2, ord: false, inl: [{ t: 'iii' }] },
      ],
    })
    // 枠の読んだ物は、そのまま本体の確かめを通る
    expect(validatePaste({ type: 'paste', seq: 1, ...r }).ok).toBe(true)
  })

  test('枠と本体の上限が同じ数', () => {
    expect(PASTE_READ_LIMITS.blocks).toBe(PASTE_LIMITS.blocks)
    expect(PASTE_READ_LIMITS.inlines).toBe(PASTE_LIMITS.inlines)
    expect(PASTE_READ_LIMITS.chars).toBe(PASTE_LIMITS.chars)
    expect(PASTE_READ_LIMITS.html).toBe(PASTE_LIMITS.html)
  })

  test('素の文字: 1行の飾りの無い文字は今のまま（null）。行は段落に', () => {
    expect(readClipboard(null, 'plain only')).toBeNull()
    expect(readClipboard(null, 'a\n\nb')).toEqual({
      plain: true,
      lossy: false,
      over: false,
      blocks: [
        { k: 'p', inl: [{ t: 'a' }] },
        { k: 'p', inl: [{ t: 'b' }] },
      ],
    })
    expect(readClipboard(null, 'x\n'.repeat(PASTE_LIMITS.blocks + 1))).toEqual({
      plain: true,
      lossy: false,
      over: true,
      blocks: [],
    })
  })

  test('URL の中の括弧は、数が合えば切らない', () => {
    expect(pasteTextRules([{ k: 'p', inl: [{ t: 'see https://ex.com/wiki/Foo_(bar) ok' }] }])[0]!.inl[1]).toEqual({
      t: 'https://ex.com/wiki/Foo_(bar)',
      a: 'https://ex.com/wiki/Foo_(bar)',
    })
    expect(pasteTextRules([{ k: 'p', inl: [{ t: 'x https://ex.com/a). y' }] }])[0]!.inl[1]).toEqual({
      t: 'https://ex.com/a',
      a: 'https://ex.com/a',
    })
  })

  test('URL の末の句読点・閉じ括弧はリンクにしない', () => {
    expect(pasteTextRules([{ k: 'p', inl: [{ t: 'https://ex.com/a。次へ see https://ex.com/a.html, ok' }] }])).toEqual([
      {
        k: 'p',
        inl: [
          { t: 'https://ex.com/a', a: 'https://ex.com/a' },
          { t: '。次へ see ' },
          { t: 'https://ex.com/a.html', a: 'https://ex.com/a.html' },
          { t: ', ok' },
        ],
      },
    ])
  })
})
