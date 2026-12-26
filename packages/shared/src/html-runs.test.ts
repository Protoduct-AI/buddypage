// TG-1: 文字の切れ目の読み（SPEC_slides_ext_v01 4.3 の 1、5.4、7.4）。
import { describe, expect, test } from 'bun:test'
import {
  annotateRuns,
  cssExternal,
  decodeRun,
  htmlAttachmentIds,
  htmlRuns,
  isEditableRun,
  runTextEdit,
  scanSlideHtml,
  slideHtmlLines,
  slideHtmlTitle,
} from './html-runs'

const A = '0123456789abcdef0123456789abcdef'
const U = '12345678-1234-1234-1234-123456789abc'

describe('htmlRuns', () => {
  test('text outside tags, with positions in the source', () => {
    const src = '<h1 class="t">題</h1>\n<p>一 <b>二</b> 三</p>'
    const runs = htmlRuns(src)
    expect(runs.map((r) => r.raw)).toEqual(['題', '一 ', '二', ' 三'])
    for (const r of runs) expect(src.slice(r.start, r.end)).toBe(r.raw)
  })

  test('skips comments, style, script, textarea, title, doctype, CDATA and whitespace-only runs', () => {
    const src =
      '<!doctype html><title>T</title><style>p{color:red}</style><script>if (a < b) x()</script>' +
      '<!-- c < d --><textarea>中</textarea><![CDATA[x]]>\n  <p>字</p>'
    expect(htmlRuns(src).map((r) => r.raw)).toEqual(['字'])
  })

  test('a > inside a quoted attribute does not end the tag', () => {
    expect(htmlRuns('<div title="a>b" data-x=\'c>d\'>箱</div>').map((r) => r.raw)).toEqual(['箱'])
  })

  test('a bare < that does not start a tag is text', () => {
    expect(htmlRuns('<p>1 < 2</p>').map((r) => r.text)).toEqual(['1 < 2'])
  })

  test('svg and math runs are marked foreign (not editable in place)', () => {
    const runs = htmlRuns('<svg><text>図</text></svg><p>後</p><math><mi>x</mi></math>')
    expect(runs.map((r) => [r.raw, r.foreign])).toEqual([
      ['図', true],
      ['後', false],
      ['x', true],
    ])
  })

  test('an unclosed comment or raw-text element runs to the end', () => {
    expect(htmlRuns('<p>前</p><!-- 閉じない <p>後</p>').map((r) => r.raw)).toEqual(['前'])
    expect(htmlRuns('<p>前</p><style>p{}').map((r) => r.raw)).toEqual(['前'])
  })
})

describe('decodeRun', () => {
  test('character references and CR LF', () => {
    expect(decodeRun('A &amp; B &lt;c&gt; &#x1F600; &#128512; &nbsp;')?.text).toBe('A & B <c> 😀 😀  ')
    expect(decodeRun('一\r\n二\r三')?.text).toBe('一\n二\n三')
  })

  test('a bare & stays; an unknown or unterminated named reference makes the run not editable', () => {
    expect(decodeRun('A & B')?.text).toBe('A & B')
    expect(decodeRun('&copy 2026')).toBeNull()
    expect(decodeRun('&notanentity;')).toBeNull()
    expect(decodeRun('&#0;')).toBeNull()
  })
})

describe('annotateRuns', () => {
  test('marks only editable runs, with the render number', () => {
    const src = '<p>一</p><svg><text>図</text></svg><p>&copy 2026</p><p>二</p>'
    const runs = htmlRuns(src)
    expect(runs.map(isEditableRun)).toEqual([true, false, false, true])
    expect(annotateRuns(src, runs, 7)).toBe(
      '<p><!--bp:7:0-->一</p><svg><text>図</text></svg><p>&copy 2026</p><p><!--bp:7:3-->二</p>',
    )
  })
})

describe('runTextEdit', () => {
  const apply = (src: string, e: { from: number; to: number; insert: string } | null) =>
    e ? src.slice(0, e.from) + e.insert + src.slice(e.to) : null

  test('only the changed part, mapped back through references', () => {
    const src = '<p>A &amp; B</p>'
    const run = htmlRuns(src)[0]!
    const e = runTextEdit(src, run, 'A & B', 'A & BC')
    expect(apply(src, e)).toBe('<p>A &amp; BC</p>')
    expect(e).toEqual({ from: 12, to: 12, insert: 'C' })
    expect(apply(src, runTextEdit(src, run, 'A & B', 'X & B'))).toBe('<p>X &amp; B</p>')
  })

  test('< and & typed by a person stay text', () => {
    const src = '<p>a</p>'
    expect(apply(src, runTextEdit(src, htmlRuns(src)[0]!, 'a', 'a<b>&x</b>'))).toBe('<p>a&lt;b>&amp;x&lt;/b></p>')
  })

  test('refuses when the text before is not the source text (a misread or a concurrent edit)', () => {
    const src = '<p>はい</p>'
    expect(runTextEdit(src, htmlRuns(src)[0]!, 'いいえ', 'いいえ！')).toBeNull()
  })

  test('refuses a range that is not a whole run of the current source', () => {
    const src = '<p>一二三</p>'
    expect(runTextEdit(src, { start: 3, end: 5 }, '一二', '一二!')).toBeNull()
    expect(runTextEdit(src, { start: 0, end: 6 }, '<p>一二三', 'x')).toBeNull()
  })

  test('a run emptied by the person can be typed into again (blank gaps are candidates; D1b)', () => {
    const src = '<p></p><p> </p>'
    const gaps = htmlRuns(src, { blank: true })
    // 先頭・タグとタグの間の 0 字の所も候補（SPEC_slides_ext_v02 4.3 の 6 の 3）
    expect(gaps.map((g) => [g.start, g.end])).toEqual([
      [0, 0],
      [3, 3],
      [7, 7],
      [10, 11],
      [15, 15],
    ])
    expect(htmlRuns(src)).toEqual([])
    expect(apply(src, runTextEdit(src, { start: 3, end: 3 }, '', '新'))).toBe('<p>新</p><p> </p>')
    expect(apply(src, runTextEdit(src, { start: 10, end: 11 }, ' ', '字'))).toBe('<p></p><p>字</p>')
    // タグ・style の中は候補にならない
    expect(runTextEdit('<style>p{}</style>', { start: 7, end: 10 }, 'p{}', 'x')).toBeNull()
  })

  test('does not split a surrogate pair', () => {
    const src = '<p>😀</p>'
    const e = runTextEdit(src, htmlRuns(src)[0]!, '😀', '😁')
    expect(apply(src, e)).toBe('<p>😁</p>')
  })

  test('the edited source keeps the same runs (fuzz over the samples)', () => {
    const samples = [
      '<h1>今週やったこと</h1><ul><li><b>文書</b>の書き出し</li><li>次は &amp; 書き出し &lt;pptx&gt;</li></ul>',
      '<table><tr><th>地域</th><td>10</td></tr></table>',
      '<p class="q">長い&nbsp;文。</p><p>— 考え方 &copy; 2026<br><span>&lt;引用&gt;</span></p>',
    ]
    for (const src of samples) {
      const runs = htmlRuns(src)
      runs.forEach((run, n) => {
        if (!isEditableRun(run)) return
        for (const after of [`${run.text}★`, `★${run.text}`, '', `${run.text}<&>`]) {
          const next = apply(src, runTextEdit(src, run, run.text!, after))
          if (after === '') {
            expect(next).not.toBeNull()
            continue
          }
          const again = htmlRuns(next!)
          expect(again.length).toBe(runs.length)
          expect(again[n]!.text).toBe(after)
        }
      })
    }
  })
})

describe('title and lines', () => {
  test('first h1, else h2, else the first run; 80 characters', () => {
    expect(slideHtmlTitle('<p>前</p><h2>副</h2><h1>  題 <b>太</b> </h1>')).toBe('題 太')
    expect(slideHtmlTitle('<p>前</p><h2>副</h2>')).toBe('副')
    expect(slideHtmlTitle('<svg><text>図</text></svg><div>\n 本文 \n</div>')).toBe('本文')
    expect(slideHtmlTitle(`<h1>${'あ'.repeat(100)}</h1>`)).toBe('あ'.repeat(80))
    expect(slideHtmlTitle('<style>h1{}</style>')).toBe('')
  })

  test('lines for the list preview', () => {
    expect(slideHtmlLines('<h1>題</h1><p>一</p><svg><text>x</text></svg><p>二</p>', 2)).toEqual(['題', '一'])
  })
})

describe('scanSlideHtml (notices after a write)', () => {
  test('counts scripts in every form', () => {
    const s = scanSlideHtml(
      '<script>x()</script><img onerror="x()" src="data:image/png;base64,AA"><a href="javascript:x()">a</a>' +
        '<svg onload="x()"><script>y()</script></svg><meta http-equiv="refresh" content="0;url=https://e.example/">',
    )
    expect(s.scripts).toBe(6)
  })

  test('external loads (images, CSS url, @import, link, embeds) but not links or attachments', () => {
    const s = scanSlideHtml(
      `<img src="https://e.example/a.png"><img src="attachment:${A}"><a href="https://ok.example/">ok</a>` +
        '<div style="background:url(//e.example/b.png)"></div><link rel="stylesheet" href="https://e.example/c.css">' +
        '<iframe></iframe><style>@import url(https://e.example/d.css); p{background:url("http://e.example/e.png")}</style>',
      `.x{background:url(attachment:${U})}`,
    )
    expect(s.external).toBe(6)
    expect(s.externalUrls).toEqual([
      'https://e.example/a.png',
      '//e.example/b.png',
      'https://e.example/c.css',
      '<iframe>',
      'https://e.example/d.css',
    ])
    expect(s.attachments).toEqual([A, U])
  })

  test('forms and no text', () => {
    expect(scanSlideHtml('<form><input><button>b</button></form>').forms).toBe(3)
    expect(scanSlideHtml('<div style="background:#000"></div>').noText).toBe(true)
    expect(scanSlideHtml('<p>字</p>').noText).toBe(false)
  })

  test('attachment ids are the two shapes only', () => {
    expect(
      htmlAttachmentIds(`attachment:${A} attachment:${A} attachment:${A}0 attachment:../x attachment:${U}`),
    ).toEqual([A, U])
  })
})

describe('TG-1 review 1: write-back next to a raw <, & or lone CR is checked after the edit', () => {
  const cases: [string, string, string][] = [
    ['<p>1 < 2</p>', '1 < 2', '1 <b 2'],
    ['<p>x < y</p>', 'x < y', 'x <! y'],
    ['<p>a & lt; b</p>', 'a & lt; b', 'a &lt; b'],
    ['<p>a & b</p>', 'a & b', 'a &amp; b'],
    ['<p>\ré</p>', '\né', '\n\né'],
  ]
  for (const [src, before, after] of cases) {
    test(JSON.stringify([src, after]), () => {
      const run = htmlRuns(src)[0]!
      expect(run.text).toBe(before)
      expect(runTextEdit(src, run, before, after)).toBeNull()
    })
  }

  test('fuzz: an accepted edit changes only its run and reads back as the typed text', () => {
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    const alphabet = ['a', 'b', ' ', '<', '&', ';', 'l', 't', '#', '\r', '\n', 'é', '😀', '!', '-', '/', 'p']
    const pick = (len: number) => Array.from({ length: len }, () => alphabet[rnd(alphabet.length)]).join('')
    let accepted = 0
    for (let i = 0; i < 3000; i++) {
      const src = `<div><p>${pick(1 + rnd(6))}</p><b>${pick(1 + rnd(4))}</b></div>`
      const runs = htmlRuns(src).filter(isEditableRun)
      if (runs.length === 0) continue
      const run = runs[rnd(runs.length)]!
      const before = run.text!
      const at = rnd(before.length + 1)
      const cut = rnd(3)
      const after = before.slice(0, at) + pick(rnd(3)) + before.slice(Math.min(before.length, at + cut))
      const e = runTextEdit(src, run, before, after)
      if (!e) continue
      accepted++
      const next = src.slice(0, e.from) + e.insert + src.slice(e.to)
      const grown = e.insert.length - (e.to - e.from)
      expect(next.slice(0, run.start)).toBe(src.slice(0, run.start))
      expect(next.slice(run.end + grown)).toBe(src.slice(run.end))
      const again = htmlRuns(next, { blank: true }).find((r) => r.start === run.start)!
      expect(again.end).toBe(run.end + grown)
      expect(again.text).toBe(after)
    }
    expect(accepted).toBeGreaterThan(500)
  })
})

describe('TG-1 review 4: the notices stay linear on hostile sources', () => {
  test('64 KiB of url( after <style>, and many <style> inside <svg>', () => {
    const a = `<style>${'url('.repeat(16 * 1024)}`
    let t = performance.now()
    scanSlideHtml(a)
    cssExternal(a)
    expect(performance.now() - t).toBeLessThan(1000)
    const b = `<svg>${'<style>x'.repeat(8 * 1024)}`
    t = performance.now()
    scanSlideHtml(b)
    expect(performance.now() - t).toBeLessThan(1000)
  })

  test('the CSS url forms still read the same', () => {
    expect(
      cssExternal('a{b:url( "https://x/1" )} c{d:url(\'//y/2\')} e{f:url(https://z/3)} g{h:url(attachment:abc)}'),
    ).toEqual(['https://x/1', '//y/2', 'https://z/3'])
  })

  test('a <style> inside <svg> is still scanned for external URLs', () => {
    expect(scanSlideHtml('<svg><style>p{background:url(https://e.example/a.png)}</style></svg>').external).toBe(1)
  })
})

describe('TG-1 review 2: url( with spaces, and <style> inside <svg>', () => {
  test('64 KiB of spaces after url( stays fast', () => {
    for (const ws of [' ', '\t', '\n']) {
      const a = `<style>url(${ws.repeat(64 * 1024)}`
      const t = performance.now()
      cssExternal(a.slice(7))
      scanSlideHtml(a, a.slice(7))
      expect(performance.now() - t).toBeLessThan(200)
    }
  })

  test('many <svg><style>url( pairs stay fast', () => {
    const a = '<svg><style>url(</svg>'.repeat(12 * 1024) // 約 256 KiB（`</style>` の探し直しが2乗になれば数秒かかる）
    const t = performance.now()
    scanSlideHtml(a)
    expect(performance.now() - t).toBeLessThan(300)
  })

  test('a <style> inside <svg> is read to its </style> (CDATA, @import, a comment first)', () => {
    expect(scanSlideHtml('<svg><style><![CDATA[p{background:url(https://e/a.png)}]]></style></svg>').external).toBe(1)
    expect(scanSlideHtml('<svg><style><![CDATA[@import url(//e/x.css);]]></style></svg>').external).toBe(1)
    expect(scanSlideHtml('<svg><style><!-- --> p{background:url(https://e/b.png)}</style></svg>').external).toBe(1)
    // 同じ所は2度数えない
    expect(scanSlideHtml('<svg><style>a{b:url(https://e/c.png)}<x/><style>d</style></svg>').external).toBe(1)
    expect(scanSlideHtml('<svg><style>a<style>p{background:url(https://x/y)}</style></svg>').external).toBe(1)
  })

  test('outside <svg>, a < inside <style> does not end it', () => {
    expect(scanSlideHtml('<style>/*<*/p{background:url(https://x/y.png)}</style>').external).toBe(1)
  })

  test('the url() forms read the same as before (quotes, spaces, attachment)', () => {
    expect(cssExternal('a{b:url(  "https://x/1"  )} c{d:url(\t//y/2\n)} e{f:url()}')).toEqual(['https://x/1', '//y/2'])
  })
})

describe('write-back details (review: weak tests)', () => {
  test('a pair that shares its low half is written back whole (😀 → 🨀, no lone surrogate)', () => {
    const src = '<p>a😀b</p>'
    const e = runTextEdit(src, htmlRuns(src)[0]!, 'a😀b', 'a🨀b')!
    expect(e).not.toBeNull()
    const next = src.slice(0, e.from) + e.insert + src.slice(e.to)
    expect(next).toBe('<p>a🨀b</p>')
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(e.insert)).toBe(false)
  })

  test('a no-break space is written as &nbsp;', () => {
    const src = '<p>ab</p>'
    const e = runTextEdit(src, htmlRuns(src)[0]!, 'ab', 'a b')!
    expect(e.insert).toBe('&nbsp;')
  })

  test('a run inside SVG is refused', () => {
    const src = '<svg><text>hi</text></svg>'
    const run = htmlRuns(src, { blank: true }).find((r) => r.raw === 'hi')!
    expect(runTextEdit(src, run, 'hi', 'ho')).toBeNull()
  })

  test('surrogates are kept whole at the front and at the back', () => {
    const src = '<p>😀x😀</p>'
    const run = htmlRuns(src)[0]!
    const apply = (e: { from: number; to: number; insert: string } | null) =>
      e ? src.slice(0, e.from) + e.insert + src.slice(e.to) : null
    expect(apply(runTextEdit(src, run, '😀x😀', '😁x😀'))).toBe('<p>😁x😀</p>')
    expect(apply(runTextEdit(src, run, '😀x😀', '😀x😁'))).toBe('<p>😀x😁</p>')
    const e = runTextEdit(src, run, '😀x😀', '😁x😀')!
    expect(/^[\uDC00-\uDFFF]/.test(e.insert) || /[\uD800-\uDBFF]$/.test(e.insert)).toBe(false)
  })
})

describe('the title and lines readers stop early (R1)', () => {
  // 前の読み方（全部の区間とタグを読んでから探す）。1回なぞる形と同じ答えになることを確かめる。
  const squash = (s: string) => s.replace(/\s+/g, ' ').trim()
  function oldTitle(src: string): string {
    const runs = htmlRuns(src)
    const tags = [...src.matchAll(/<(\/?)(h[12])\b[^>]*>/gi)].map((m) => ({
      name: m[2]!.toLowerCase(),
      closing: m[1] === '/',
      start: m.index!,
      end: m.index! + m[0].length,
    }))
    for (const name of ['h1', 'h2']) {
      const open = tags.find((t) => t.name === name && !t.closing)
      if (!open) continue
      const close = tags.find((t) => t.name === name && t.closing && t.start > open.start)
      const end = close ? close.start : src.length
      const t = squash(
        runs
          .filter((r) => r.start >= open.end && r.end <= end && !r.foreign)
          .map((r) => r.text ?? r.raw)
          .join(''),
      )
      if (t) return [...t].slice(0, 80).join('')
    }
    const first = runs.find((r) => !r.foreign)
    return first ? [...squash(first.text ?? first.raw)].slice(0, 80).join('') : ''
  }
  const parts = [
    '<h1>',
    '</h1>',
    '<h2>',
    '</h2>',
    '<p>',
    '</p>',
    ' ',
    'あ',
    'x &amp; y',
    '<b>b</b>',
    '<svg><text>s</text></svg>',
  ]

  test('fuzz: the same title as reading everything first', () => {
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    for (let k = 0; k < 3000; k++) {
      const src = Array.from({ length: 1 + rnd(12) }, () => parts[rnd(parts.length)]).join('')
      expect(slideHtmlTitle(src)).toBe(oldTitle(src))
    }
  })

  test('a title at the top of a large source does not read the rest', () => {
    const tail = '<p>本文の行 &amp; もう少し</p>'.repeat(10_000) // 約 260 KiB
    const big = `<h1>題</h1>${tail}`
    expect(slideHtmlTitle(big)).toBe('題')
    expect(slideHtmlLines(big, 3)).toEqual(['題', '本文の行 & もう少し', '本文の行 & もう少し'])
    const t0 = performance.now()
    for (let i = 0; i < 50; i++) {
      slideHtmlTitle(big)
      slideHtmlLines(big)
    }
    // 50 回で 1 秒より十分短い（全部を読むと 1 回で数十 ms。負荷の高い Mac でも余裕を持たせた目安）。
    expect(performance.now() - t0).toBeLessThan(250)
  })
})
