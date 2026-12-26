// TJ-9d: 枠の側の貼る形の読み手（8.5 の 11 の (3)。DOM を作らない。J19）。
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { decodeClipboardText, PASTE_DEPTH_MAX, type PasteBlock, readClipboard } from '../src/slide/paste-read'

const blocks = (html: string, plain = 'x') => readClipboard(html, plain)?.blocks

describe('readClipboard: 読みの表', () => {
  const table: Array<[string, string, PasteBlock[] | undefined]> = [
    [
      '太字',
      '<p>a <b>b</b> <strong>c</strong></p>',
      [{ k: 'p', inl: [{ t: 'a ' }, { t: 'b', b: true }, { t: ' ' }, { t: 'c', b: true }] }],
    ],
    ['斜体', '<p><i>a</i><em>b</em> c</p>', [{ k: 'p', inl: [{ t: 'ab', i: true }, { t: ' c' }] }]],
    ['コード', '<p>run <code>ls -a</code></p>', [{ k: 'p', inl: [{ t: 'run ' }, { t: 'ls -a', c: true }] }]],
    [
      'リンク',
      '<p><a href="https://ex.com/a?b=1&amp;c=2">x</a></p>',
      [{ k: 'p', inl: [{ t: 'x', a: 'https://ex.com/a?b=1&c=2' }] }],
    ],
    [
      '段落',
      '<p>a</p><p>b</p><div>c<br>d</div>',
      [
        { k: 'p', inl: [{ t: 'a' }] },
        { k: 'p', inl: [{ t: 'b' }] },
        { k: 'p', inl: [{ t: 'c' }, { br: true }, { t: 'd' }] },
      ],
    ],
    [
      '2段のリスト',
      '<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>',
      [
        { k: 'li', lvl: 1, ord: true, inl: [{ t: 'a' }] },
        { k: 'li', lvl: 2, ord: false, inl: [{ t: 'b' }] },
        { k: 'li', lvl: 1, ord: true, inl: [{ t: 'c' }] },
      ],
    ],
    [
      '表（行ごとに段落、セルは空白で）',
      '<table><tr><td>a</td><td>b</td></tr><tr><th>c</th></tr></table>',
      [
        { k: 'p', inl: [{ t: 'a b' }] },
        { k: 'p', inl: [{ t: 'c' }] },
      ],
    ],
    [
      '画像は落とす',
      '<p>a<img src="https://evil.example/x.png">b</p><p>z</p>',
      [
        { k: 'p', inl: [{ t: 'ab' }] },
        { k: 'p', inl: [{ t: 'z' }] },
      ],
    ],
    [
      'script は読まない',
      '<p>a<script>alert(1)</script>b</p><p>z</p>',
      [
        { k: 'p', inl: [{ t: 'ab' }] },
        { k: 'p', inl: [{ t: 'z' }] },
      ],
    ],
    [
      'style・link は読まない',
      '<style>@import url(https://evil.example/a.css); p{color:red}</style><link rel="stylesheet" href="https://evil.example/b.css"><p>a</p><p>z</p>',
      [
        { k: 'p', inl: [{ t: 'a' }] },
        { k: 'p', inl: [{ t: 'z' }] },
      ],
    ],
    [
      '閉じないタグ',
      '<p>a <b>b <i>c',
      [{ k: 'p', inl: [{ t: 'a ' }, { t: 'b ', b: true }, { t: 'c', b: true, i: true }] }],
    ],
    [
      'font-weight: normal の b（Google ドキュメントの包み）',
      '<b style="font-weight:normal;" id="docs-internal-guid-1"><span style="font-weight:700">a</span><span>b</span></b>',
      [{ k: 'p', inl: [{ t: 'a', b: true }, { t: 'b' }] }],
    ],
    [
      'タグの形の文字は文字のまま',
      '<p>&lt;b&gt;x&lt;/b&gt; &lt;script&gt;</p><p>z</p>',
      [
        { k: 'p', inl: [{ t: '<b>x</b> <script>' }] },
        { k: 'p', inl: [{ t: 'z' }] },
      ],
    ],
  ]
  for (const [name, html, want] of table) test(name, () => expect(blocks(html)).toEqual(want))

  test('項目の中の p・div・pre は項目を割らない（型の欄・Google ドキュメントの `<li><p>…</p></li>`）', () => {
    const li = (inl: PasteBlock['inl'], lvl: 1 | 2 = 1): PasteBlock => ({ k: 'li', lvl, ord: false, inl })
    expect(blocks('<ul><li><p>a</p></li><li><p>b</p><ul><li><p>c</p></li></ul></li></ul>')).toEqual([
      li([{ t: 'a' }]),
      li([{ t: 'b' }]),
      li([{ t: 'c' }], 2),
    ])
    expect(
      blocks(
        '<b style="font-weight:normal"><ul><li><p><span>one</span></p></li><li><p><span style="font-weight:700">two</span></p></li></ul></b>',
      ),
    ).toEqual([li([{ t: 'one' }]), li([{ t: 'two', b: true }])])
    expect(blocks('<ul><li>x<pre>l1\nl2</pre></li></ul>')).toEqual([
      li([{ t: 'x' }, { br: true }, { t: 'l1' }, { br: true }, { t: 'l2' }]),
    ])
    expect(blocks('<ul><li><p>a</p><div>b</div></li></ul><p>after</p>')).toEqual([
      li([{ t: 'a' }, { br: true }, { t: 'b' }]),
      { k: 'p', inl: [{ t: 'after' }] },
    ])
  })

  test('落とした物があれば lossy（画像・表・危ないリンク）、無ければ false', () => {
    expect(readClipboard('<p>a<img src="x">b</p><p>z</p>', 'ab')?.lossy).toBe(true)
    expect(readClipboard('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>', 'a b')?.lossy).toBe(true)
    expect(readClipboard('<p><a href="javascript:alert(1)">x</a>*</p>', 'x')?.lossy).toBe(true)
    expect(readClipboard('<p><b>a</b></p>', 'a')?.lossy).toBe(false)
  })

  test('印も改行も引き金の字も無い1行は今のまま（null。落とした画像があっても、ブラウザーの文字の貼り付けと同じ）', () => {
    expect(readClipboard('<p>plain</p>', 'plain')).toBeNull()
    expect(readClipboard('<p>a<img src="x">b</p>', 'ab')).toBeNull()
    expect(readClipboard('<span>plain</span>', 'plain')).toBeNull()
    expect(readClipboard(null, 'a **b**')).not.toBeNull()
    expect(readClipboard(null, 'see https://ex.com')).not.toBeNull()
  })

  test('内側で決まった太字・斜体が勝つ', () => {
    expect(readClipboard('<strong>a<span style="font-weight:normal">n</span></strong>', 'an')?.blocks).toEqual([
      { k: 'p', inl: [{ t: 'a', b: true }, { t: 'n' }] },
    ])
    expect(
      readClipboard('<span style="font-style:italic">a<em style="font-style:normal">n</em></span>', 'an')?.blocks,
    ).toEqual([{ k: 'p', inl: [{ t: 'a', i: true }, { t: 'n' }] }])
  })

  test('HTML が上限を越えたら、文字だけに切り替えず over を送る（8.5 の 11 の (3)）', () => {
    expect(readClipboard(`<p>${'<b>x</b> '.repeat(250)}</p>`, 'x')).toEqual({
      plain: false,
      lossy: false,
      over: true,
      blocks: [],
    })
  })

  test('閉じない入れ子が深くても、時間は長さに比例し、深さ 512 を越えたら文字だけにして lossy', () => {
    expect(readClipboard('<span>x'.repeat(PASTE_DEPTH_MAX), 'x')).toBeNull()
    expect(readClipboard('<span>x'.repeat(PASTE_DEPTH_MAX + 1), 'a\nb')).toEqual({
      plain: true,
      lossy: true,
      over: false,
      blocks: [
        { k: 'p', inl: [{ t: 'a' }] },
        { k: 'p', inl: [{ t: 'b' }] },
      ],
    })
    for (const html of ['<span>x'.repeat(100_000), '<b>'.repeat(349_525), '<i><b>x</i>'.repeat(60_000)]) {
      const t = performance.now()
      readClipboard(html, 'x')
      expect(performance.now() - t).toBeLessThan(1500)
    }
  })

  test('参照は6つと数字の形だけ戻す', () => {
    expect(decodeClipboardText('&lt;&#60;&#x3C;&foo;&#xD800;&#0;')).toBe('<<<&foo;��')
  })
})

describe('J19: 読み手は DOM を作らない', () => {
  test('DOMParser・innerHTML・template・createElement を使わない', () => {
    const src = readFileSync(new URL('../src/slide/paste-read.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')
    for (const w of [
      'DOMParser',
      'innerHTML',
      'outerHTML',
      'createElement',
      'createRange',
      'insertAdjacentHTML',
      'document',
    ])
      expect(src.includes(w)).toBe(false)
  })
})
