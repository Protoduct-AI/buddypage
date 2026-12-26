// TG-6: 枠の中の文字の書き戻し（write-back.ts）。SPEC_slides_ext_v02 10章の「TG-6 の場合の表」の 12 個と、上限・形の守り。
// 2人の部屋は、2つの Y.Doc の間で更新を渡して作る（相手の直しは、自分の描きの後・自分の `text` の前に届く）。
import { describe, expect, test } from 'bun:test'
import { htmlRuns, markedTags } from '@app/shared'
import * as Y from 'yjs'
import {
  anchorRuns,
  anchorTags,
  RESIDUE_KEEP_MS,
  type RunAnchors,
  sweepResidue,
  writeBack,
  writeTagStyle,
} from './write-back'

const ME = Symbol('me')

function room(src: string) {
  const a = new Y.Doc()
  const b = new Y.Doc()
  a.getText('html:s').insert(0, src)
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  a.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') Y.applyUpdate(b, u, 'remote')
  })
  b.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') Y.applyUpdate(a, u, 'remote')
  })
  const mine = a.getText('html:s')
  const theirs = b.getText('html:s')
  return { mine, theirs }
}

/** 描く（写しを作るのと同じ時に覚える）。 */
const draw = (t: Y.Text, seq = 1): RunAnchors => anchorRuns(t, t.toString(), seq)

/** 文字の区間の番号（写しの印と同じ。`htmlRuns(src)` の添え字）。 */
const runOf = (src: string, text: string, nth = 0) => {
  const list = htmlRuns(src)
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.text === text)
  const hit = list[nth]
  if (!hit) throw new Error(`no run ${text}`)
  return hit.i
}

/** 相手が、文字の位置で直す。 */
const theyEdit = (t: Y.Text, at: number, del: number, ins = '') =>
  t.doc?.transact(() => {
    if (del) t.delete(at, del)
    if (ins) t.insert(at, ins)
  })

describe('TG-6 の場合の表（v02 10章）', () => {
  test('1. 同じ文字のセルが2つ。相手が前にセルを足した後、2つめに打つ → 2つめに入る', () => {
    const src = '<table><tr><td>はい</td><td>はい</td></tr></table>'
    const { mine, theirs } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'はい', 1)
    theyEdit(theirs, src.indexOf('<td>'), 0, '<td>はい</td>')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'はい', after: 'はいX' }, ME)).toEqual({
      ok: true,
      changed: true,
    })
    expect(mine.toString()).toBe('<table><tr><td>はい</td><td>はい</td><td>はいX</td></tr></table>')
    expect(theirs.toString()).toBe(mine.toString())
  })

  test('2. 区間の頭に打つ → 続けて頭に打つ → 末尾に打つ → 3回とも入る', () => {
    const src = '<p>Hello</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Hello')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Hello', after: 'AHello' }, ME).ok).toBe(true)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'AHello', after: 'BAHello' }, ME).ok).toBe(true)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'BAHello', after: 'BAHello!' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<p>BAHello!</p>')
  })

  test('3. 頭の字を消す → 続けて打つ → 入る', () => {
    const src = '<p>Hello</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Hello')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Hello', after: 'ello' }, ME).ok).toBe(true)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'ello', after: 'Jello' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<p>Jello</p>')
  })

  test('4. 全部消す → 打ち直す → 頭に打つ → 3回とも入る', () => {
    const src = '<ul><li>One</li><li>Two</li></ul>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'One')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'One', after: '' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<ul><li></li><li>Two</li></ul>')
    expect(writeBack(mine, anchors, { seq: 1, run, before: '', after: 'Eins' }, ME).ok).toBe(true)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Eins', after: '1 Eins' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<ul><li>1 Eins</li><li>Two</li></ul>')
  })

  test('5. 全部消した後、相手が前にセルを足す → 打ち直す → 自分のセルに入る', () => {
    const src = '<table><tr><td>A</td><td>B</td></tr></table>'
    const { mine, theirs } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'B')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'B', after: '' }, ME).ok).toBe(true)
    theyEdit(theirs, theirs.toString().indexOf('<td>'), 0, '<td></td>')
    expect(writeBack(mine, anchors, { seq: 1, run, before: '', after: 'Z' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<table><tr><td></td><td>A</td><td>Z</td></tr></table>')
  })

  test.each([
    ['頭', 0],
    ['途中', 2],
    ['末尾', 5],
  ])('6. 相手が、同じ区間の%sに足した → 入らない', (_, offset) => {
    const src = '<p>Hello</p>'
    const { mine, theirs } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Hello')
    theyEdit(theirs, 3 + offset, 0, 'Q')
    const before = mine.toString()
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Hello', after: 'Hello!' }, ME).ok).toBe(false)
    expect(mine.toString()).toBe(before)
  })

  test.each([
    ['<style>', '<style>', '</style>'],
    ['属性', '<p title="', '">'],
    ['コメント', '<!--', '-->'],
  ])('7. 相手が、その区間を %s で包んだ → 入らない', (_, open, close) => {
    const src = '<div>Hello</div>'
    const { mine, theirs } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Hello')
    theirs.doc?.transact(() => {
      theirs.insert(10, close)
      theirs.insert(5, open)
    })
    const before = mine.toString()
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Hello', after: 'Hello!' }, ME).ok).toBe(false)
    expect(mine.toString()).toBe(before)
  })

  test('8. 相手が、その要素を消した → 入らない', () => {
    const src = '<div><p>Keep</p><p>Gone</p><p>Gone</p></div>'
    const { mine, theirs } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Gone')
    theyEdit(theirs, src.indexOf('<p>Gone'), '<p>Gone</p>'.length)
    const before = mine.toString()
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Gone', after: 'Gone!' }, ME).ok).toBe(false)
    expect(mine.toString()).toBe(before)
  })

  test('9. 相手が、前のタグを丸ごと書き換えた（<td> → <th>）→ 入る', () => {
    const src = '<tr><td>Name</td></tr>'
    const { mine, theirs } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Name')
    theirs.doc?.transact(() => {
      theirs.delete(src.indexOf('</td>'), 5)
      theirs.insert(src.indexOf('</td>'), '</th>')
      theirs.delete(src.indexOf('<td>'), 4)
      theirs.insert(src.indexOf('<td>'), '<th>')
    })
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Name', after: 'Names' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<tr><th>Names</th></tr>')
  })

  test('10. 参照（&amp;）のある区間に < を打つ → &lt; で入る。前の参照は変わらない', () => {
    const src = '<p>A &amp; B</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'A & B')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'A & B', after: 'A & B <' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<p>A &amp; B &lt;</p>')
  })

  test('11. seq が古い text → 入らない', () => {
    const src = '<p>Hello</p>'
    const { mine } = room(src)
    const anchors = draw(mine, 2)
    const run = runOf(src, 'Hello')
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Hello', after: 'Hello!' }, ME)).toEqual({
      ok: false,
      reason: 'seq',
    })
    expect(writeBack(mine, null, { seq: 2, run, before: 'Hello', after: 'Hello!' }, ME).ok).toBe(false)
    expect(mine.toString()).toBe(src)
  })

  test('12. ソースの先頭が区間（前にタグが無い）→ 2 と同じに入る', () => {
    const src = 'Hello<p>x</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const run = runOf(src, 'Hello')
    expect(run).toBe(0)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'Hello', after: 'AHello' }, ME).ok).toBe(true)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'AHello', after: 'BAHello' }, ME).ok).toBe(true)
    expect(writeBack(mine, anchors, { seq: 1, run, before: 'BAHello', after: 'BAHello!' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('BAHello!<p>x</p>')
  })
})

describe('書き戻しの守り', () => {
  test('1回の transact で入れ、印（origin）が付く。取り消しは自分の直しだけ', () => {
    const src = '<p>Hello</p><p>World</p>'
    const { mine, theirs } = room(src)
    const undo = new Y.UndoManager(mine, { trackedOrigins: new Set([ME]) })
    const anchors = draw(mine)
    let transactions = 0
    mine.doc?.on('afterTransaction', (tr: Y.Transaction) => {
      if (tr.origin === ME) transactions++
    })
    expect(writeBack(mine, anchors, { seq: 1, run: runOf(src, 'Hello'), before: 'Hello', after: 'Hi' }, ME).ok).toBe(
      true,
    )
    expect(transactions).toBe(1)
    theyEdit(theirs, theirs.toString().indexOf('World'), 0, 'Big ')
    undo.undo()
    expect(mine.toString()).toBe('<p>Hello</p><p>Big World</p>')
  })

  test('印の無い区間・SVG の中・参照を解けない区間は、番号の覚えが無い', () => {
    const src = '<p>a</p><svg><text>b</text></svg><p>x &bogus y</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const runs = htmlRuns(src)
    expect([...anchors.starts.keys()]).toEqual([0])
    for (let i = 1; i < runs.length; i++)
      expect(writeBack(mine, anchors, { seq: 1, run: i, before: runs[i]?.text ?? '', after: 'z' }, ME)).toEqual({
        ok: false,
        reason: 'anchor',
      })
  })

  test('同じ文字は入れない（何もしない）。素の < の隣で、つながって形が変わる時は入れない', () => {
    const src = '<p>a<</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    expect(writeBack(mine, anchors, { seq: 1, run: 0, before: 'a<', after: 'a<' }, ME)).toEqual({
      ok: true,
      changed: false,
    })
    // `<` の後ろに `b` を入れると `<b` になる（runTextEdit が入れた後の形を見て断る）。素の `<` は参照に書き換えて入る。
    expect(writeBack(mine, anchors, { seq: 1, run: 0, before: 'a<', after: 'a<b' }, ME).ok).toBe(false)
  })

  test('上限を越える時は入れない（ソースは変えない）', () => {
    const src = '<p>Hello</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    const r = writeBack(mine, anchors, { seq: 1, run: 0, before: 'Hello', after: `Hello${'x'.repeat(40)}` }, ME, 30)
    expect(r).toEqual({ ok: false, reason: 'too_big' })
    expect(mine.toString()).toBe(src)
  })

  test('サロゲートの組を割らない', () => {
    const src = '<p>😀</p>'
    const { mine } = room(src)
    const anchors = draw(mine)
    expect(writeBack(mine, anchors, { seq: 1, run: 0, before: '😀', after: '😁' }, ME).ok).toBe(true)
    expect(mine.toString()).toBe('<p>😁</p>')
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// TJ-4: 開きタグの宣言の書き戻し（8.2）と、残りかすの後始末（10.4 の c5・c9）

describe('開きタグの宣言の書き戻し（TJ-4）', () => {
  const tagsOf = (t: Y.Text, seq = 1) => anchorTags(t, markedTags(t.toString()), seq, 400)

  test('描いた後に相手が前に文字を足しても、覚えた要素に書く。続けて書いても同じ覚えで書ける', () => {
    const { mine, theirs } = room('<div><h1>A</h1><p>B</p></div>')
    const anchors = tagsOf(mine)
    theirs.insert(0, '<p>new</p>')
    const r = writeTagStyle(mine, anchors, 1, 2, { style: { translate: '80px 0px' } }, ME, 0)
    expect(r.ok).toBe(true)
    expect(mine.toString()).toBe('<p>new</p><div><h1>A</h1><p style="translate: 80px 0px;">B</p></div>')
    const r2 = writeTagStyle(mine, anchors, 1, 2, { style: { translate: '81px 0px' } }, ME, 0)
    expect(r2.ok).toBe(true)
    expect(theirs.toString()).toBe('<p>new</p><div><h1>A</h1><p style="translate: 81px 0px;">B</p></div>')
  })

  test('描きが違う・相手が要素を消した・読めない style は入れない', () => {
    const { mine, theirs } = room('<div><p style="a: b; {">B</p><h2>C</h2></div>')
    const anchors = tagsOf(mine)
    expect(writeTagStyle(mine, anchors, 2, 1, { style: { width: '10px' } }, ME, 0)).toEqual({
      ok: false,
      reason: 'seq',
    })
    expect(writeTagStyle(mine, anchors, 1, 1, { style: { width: '10px' } }, ME, 0)).toEqual({
      ok: false,
      reason: 'style',
    })
    const at = theirs.toString().indexOf('<h2>')
    theirs.delete(at, '<h2>C</h2>'.length)
    expect(writeTagStyle(mine, anchors, 1, 2, { style: { width: '10px' } }, ME, 0)).toEqual({
      ok: false,
      reason: 'anchor',
    })
    expect(mine.toString()).toBe('<div><p style="a: b; {">B</p></div>')
  })

  test('書いてよくない宣言は入れない（position: static など）', () => {
    const { mine } = room('<div>x</div>')
    expect(writeTagStyle(mine, tagsOf(mine), 1, 0, { style: { position: 'static' } }, ME, 0)).toEqual({
      ok: false,
      reason: 'value',
    })
  })

  test('c5・c9: 同時に要素を消されて宣言がタグの外に残ったら、書いた側が自分で消す。30 秒を過ぎたら触らない', () => {
    // 互いに届く前に、片方が書き、片方が要素を消す（届くのを止めて作る）。
    const a = new Y.Doc()
    const b = new Y.Doc()
    a.getText('t').insert(0, '<div><p>B</p></div>')
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    const mine = a.getText('t')
    const theirs = b.getText('t')
    const r = writeTagStyle(mine, tagsOf(mine), 1, 1, { style: { translate: '5px 0px' } }, ME, 1000)
    if (!r.ok) throw new Error(r.reason)
    theirs.delete('<div>'.length, '<p>B</p>'.length)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    expect(mine.toString()).toContain('translate')
    expect(sweepResidue(mine, r.pieces, 1000 + RESIDUE_KEEP_MS, ME)).toEqual([])
    expect(mine.toString()).toContain('translate')
    const left = sweepResidue(mine, r.pieces, 2000, ME)
    expect(left).toEqual([])
    expect(mine.toString()).toBe('<div></div>')
  })

  test('まだタグの中にある・ほかの人が触った文字は消さない', () => {
    const { mine, theirs } = room('<div><p>B</p></div>')
    const r = writeTagStyle(mine, tagsOf(mine), 1, 1, { style: { width: '10px' } }, ME, 0)
    if (!r.ok) throw new Error(r.reason)
    expect(sweepResidue(mine, r.pieces, 10, ME)).toHaveLength(r.pieces.length)
    const at = theirs.toString().indexOf('10px')
    theirs.insert(at, '1')
    const before = mine.toString()
    sweepResidue(mine, r.pieces, 10, ME)
    expect(mine.toString()).toBe(before)
  })
})
