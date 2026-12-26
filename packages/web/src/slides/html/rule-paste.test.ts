// TJ-9d: 打ちながらの書式（`rule`）と書式を残した貼り付け（`paste`）の、本体の入口（edit.ts）。後始末の f 行（10.6）も。
import { describe, expect, test } from 'bun:test'
import type { SlidePasteRaw } from '@app/content/slide/protocol'
import * as Y from 'yjs'
import { createInplace, type InplaceClock } from './edit'

function fakeClock() {
  let now = 0
  let id = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const clock: InplaceClock = {
    now: () => now,
    setTimeout(fn, ms) {
      id += 1
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout(t) {
      timers.delete(t as number)
    },
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      timers.delete(next[0])
      now = next[1].at
      next[1].fn()
    }
    now = end
  }
  return { clock, advance }
}

function side(doc: Y.Doc) {
  const c = fakeClock()
  const ytext = doc.getText('html:s')
  const log: string[] = []
  const inplace = createInplace(
    ytext,
    {
      rerender: () => log.push('rerender'),
      rejected: (_a, reason) => log.push(`rejected:${reason}`),
      others: (on) => log.push(`others:${on}`),
      note: (n) => log.push(`note:${n}`),
      say: (s) => log.push(`say:${s}`),
    },
    c.clock,
  )
  return { doc, ytext, log, inplace, advance: c.advance }
}

function setup(src: string) {
  const doc = new Y.Doc()
  doc.getText('html:s').insert(0, src)
  return side(doc)
}

function pair(src: string) {
  const a = new Y.Doc()
  a.clientID = 1
  a.getText('html:s').insert(0, src)
  const b = new Y.Doc()
  b.clientID = 2
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  const sync = () => {
    const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
    const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
    Y.applyUpdate(b, ua, 'remote')
    Y.applyUpdate(a, ub, 'remote')
  }
  return { A: side(a), B: side(b), sync }
}

const body = (blocks: unknown, more: Partial<SlidePasteRaw> = {}): SlidePasteRaw => ({
  type: 'paste',
  seq: 1,
  plain: false,
  lossy: false,
  over: false,
  blocks,
  ...more,
})
const para = (t: string) => ({ k: 'p', inl: [{ t }] })

/** 打ち始め（描き 1、要素 el、選び run:from〜to）。 */
function begin(s: ReturnType<typeof setup>, el: number, run: number, at: number, to = at) {
  s.inplace.annotate(1)
  s.inplace.start(1, el)
  s.inplace.sel(1, run, at, to)
}

describe('打ちながらの書式（TJ-9d。8.5 の 10）', () => {
  test('`- `: 段落をリストに変え、after_rule つきで項目の頭から直し直す', () => {
    const s = setup('<p>- </p>')
    begin(s, 0, 0, 2)
    expect(s.inplace.key(1, 'rule')).toEqual({ kind: 'redraw' })
    expect(s.ytext.toString()).toBe('<ul><li></li></ul>')
    expect(s.log).toEqual(['rerender'])
    s.inplace.annotate(2)
    expect(s.inplace.resume(2)).toEqual({ seq: 2, el: 1, sel: { run: 0, from: 0, to: 0 }, afterRule: true })
  })

  test('`1. ` は番号のリスト。`2. ` と項目の中の `- ` は何もしない（key_none）', () => {
    const a = setup('<p>1. </p>')
    begin(a, 0, 0, 3)
    expect(a.inplace.key(1, 'rule')).toEqual({ kind: 'redraw' })
    expect(a.ytext.toString()).toBe('<ol><li></li></ol>')
    const b = setup('<p>2. </p>')
    begin(b, 0, 0, 3)
    expect(b.inplace.key(1, 'rule')).toEqual({ kind: 'none' })
    expect(b.ytext.toString()).toBe('<p>2. </p>')
    const c = setup('<ul><li>- </li></ul>')
    begin(c, 1, 0, 2)
    expect(c.inplace.key(1, 'rule')).toEqual({ kind: 'none' })
    expect([...b.log, ...c.log]).toEqual([])
  })

  test('`**字**`・`*字*`・`` `字` ``: 記号を消して包み、閉じタグの後ろ（空の区間）で直し直す', () => {
    for (const [src, at, want] of [
      ['<p>x **ab**</p>', 8, '<p>x <strong>ab</strong></p>'],
      ['<p>x *ab*</p>', 6, '<p>x <em>ab</em></p>'],
      ['<p>x `ab`</p>', 6, '<p>x <code>ab</code></p>'],
    ] as const) {
      const s = setup(src)
      begin(s, 0, 0, at)
      expect(s.inplace.key(1, 'rule')).toEqual({ kind: 'redraw' })
      expect(s.ytext.toString()).toBe(want)
      s.inplace.annotate(2)
      // 区間 0 = 「x 」、1 = 印の中の「ab」、2 = 閉じタグの後ろの空の区間。
      expect(s.inplace.resume(2)).toEqual({ seq: 2, el: 0, sel: { run: 2, from: 0, to: 0 }, afterRule: true })
    }
  })

  test('URL と空白: 字は消さずにリンクにする。カーソルは空白の後ろ', () => {
    const s = setup('<p>see https://ex.com/a </p>')
    begin(s, 0, 0, 21)
    expect(s.inplace.key(1, 'rule')).toEqual({ kind: 'redraw' })
    expect(s.ytext.toString()).toBe('<p>see <a href="https://ex.com/a">https://ex.com/a</a> </p>')
  })

  test('当たらない・幅がある・ほかの人の直しを待たせている時は、案内なしで何もしない', () => {
    const s = setup('<p>ab </p>')
    begin(s, 0, 0, 3)
    expect(s.inplace.key(1, 'rule')).toEqual({ kind: 'none' })
    const w = setup('<p>**ab**</p>')
    begin(w, 0, 0, 0, 6)
    expect(w.inplace.key(1, 'rule')).toEqual({ kind: 'none' })
    const { A, B, sync } = pair('<p>- </p><p>z</p>')
    begin(A, 0, 0, 2)
    B.ytext.insert(B.ytext.length, '<p>y</p>')
    sync()
    expect(A.inplace.key(1, 'rule')).toEqual({ kind: 'none' })
    expect(A.ytext.toString()).toBe('<p>- </p><p>z</p><p>y</p>')
    expect([...s.log, ...w.log, ...A.log.filter((l) => l.startsWith('note'))]).toEqual([])
  })

  test('書いた直後の取り消し: 記号つきの字に戻し、書く前のカーソルで直し直す（after_rule なし）', () => {
    const s = setup('<p>x **ab**</p>')
    begin(s, 0, 0, 8)
    s.inplace.key(1, 'rule')
    s.inplace.annotate(2)
    const r = s.inplace.resume(2)
    expect(r?.afterRule).toBe(true)
    s.inplace.start(2, 0)
    expect(s.inplace.undo()).toBe(true)
    expect(s.ytext.toString()).toBe('<p>x **ab**</p>')
    s.inplace.annotate(3)
    expect(s.inplace.resume(3)).toEqual({ seq: 3, el: 0, sel: { run: 0, from: 8, to: 8 } })
    // 戻す物が無ければ偽（枠のためた字を放す）。
    expect(setup('<p>a</p>').inplace.undo()).toBe(false)
    // ほかの人の直しで形が変わっていれば、戻しても直し直さないので偽（枠のためた字を待たせない）。
    const o = setup('<p>x **ab**</p><p>q</p>')
    begin(o, 0, 0, 8)
    o.inplace.key(1, 'rule')
    o.inplace.annotate(2)
    o.inplace.resume(2)
    o.inplace.start(2, 0)
    o.ytext.doc!.transact(() => o.ytext.insert(o.ytext.length - 4, 'Z'), 'remote')
    expect(o.inplace.undo()).toBe(false)
    expect(o.ytext.toString()).toBe('<p>x **ab**</p><p>qZ</p>')
  })

  test('書いた後に打ってから取り消すと、直し直さない（今の取り消しのまま）', () => {
    const s = setup('<p>- </p>')
    begin(s, 0, 0, 2)
    s.inplace.key(1, 'rule')
    s.inplace.annotate(2)
    s.inplace.resume(2)
    s.inplace.start(2, 1)
    s.inplace.text({ seq: 2, run: 0, before: '', after: 'q' })
    s.inplace.undo()
    s.inplace.annotate(3)
    expect(s.inplace.resume(3)).toBeNull()
  })
})

describe('書式を残した貼り付け（TJ-9d。8.5 の 11）', () => {
  test('① 1つ: 太字とリンクを残してカーソルの位置に入れ、貼った末で直し直す', () => {
    const s = setup('<p>abcd</p>')
    begin(s, 0, 0, 2)
    const out = s.inplace.paste(
      1,
      body([
        {
          k: 'p',
          inl: [
            { t: 'X', b: true },
            { t: 'Y', a: 'https://ex.com/' },
          ],
        },
      ]),
    )
    expect(out).toEqual({ kind: 'redraw' })
    expect(s.ytext.toString()).toBe('<p>ab<strong>X</strong><a href="https://ex.com/">Y</a>cd</p>')
    expect(s.log).toEqual(['rerender'])
  })

  test('③ 段落の中に3つの段落: E を割って間に入れる。選びに幅があれば置き換える', () => {
    const s = setup('<p>abcd</p>')
    begin(s, 0, 0, 1, 3)
    s.inplace.paste(1, body([para('1'), para('2'), para('3')]))
    expect(s.ytext.toString()).toBe('<p>a1</p><p>2</p><p>3d</p>')
  })

  test('② 項目の中・④ 見出しとセル（<br> でつなぎ、lossy の知らせ）', () => {
    const li = setup('<ul><li>ab</li></ul>')
    begin(li, 1, 0, 1)
    li.inplace.paste(1, body([para('1'), para('2')]))
    expect(li.ytext.toString()).toBe('<ul><li>a1</li><li>2b</li></ul>')
    const h = setup('<h1>ab</h1>')
    begin(h, 0, 0, 1)
    h.inplace.paste(1, body([para('1'), para('2')]))
    expect(h.ytext.toString()).toBe('<h1>a1<br>2b</h1>')
    expect(h.log).toContain('note:pasteLossy')
    const td = setup('<table><tr><td>ab</td></tr></table>')
    begin(td, 2, 0, 1)
    td.inplace.paste(1, body([para('1'), para('2')]))
    expect(td.ytext.toString()).toBe('<table><tr><td>a1<br>2b</td></tr></table>')
  })

  test('lossy の印・本体が落とした危ないリンクは「一部の書式は外しました」を1回', () => {
    const a = setup('<p>ab</p>')
    begin(a, 0, 0, 1)
    a.inplace.paste(1, body([{ k: 'p', inl: [{ t: 'x' }] }, para('y')], { lossy: true }))
    expect(a.log.filter((l) => l === 'note:pasteLossy')).toHaveLength(1)
    const b = setup('<p>ab</p>')
    begin(b, 0, 0, 1)
    b.inplace.paste(1, body([{ k: 'p', inl: [{ t: 'x', a: 'javascript:alert(1)' }] }]))
    expect(b.ytext.toString()).toBe('<p>axb</p>')
    expect(b.log).toContain('note:pasteLossy')
  })

  test('over: 入れずに「大きすぎます」。形が外れた知らせ（J18）は何もしない', () => {
    const s = setup('<p>ab</p>')
    begin(s, 0, 0, 1)
    expect(s.inplace.paste(1, body([], { over: true }))).toEqual({ kind: 'none' })
    expect(s.log).toEqual(['note:pasteOver'])
    for (const bad of [
      body([]),
      body([{ k: 'h1', inl: [{ t: 'x' }] }]),
      body([{ k: 'p', inl: [{ t: 'x', s: true }] }]),
      body([{ k: 'p', inl: [{ t: '' }] }]),
      { ...body([para('x')]), extra: 1 } as unknown as SlidePasteRaw,
      body([para('x')], { plain: 'yes' as unknown as boolean }),
      body(Array.from({ length: 201 }, () => para('x'))),
    ]) {
      expect(s.inplace.paste(1, bad)).toEqual({ kind: 'none' })
    }
    expect(s.ytext.toString()).toBe('<p>ab</p>')
    expect(s.log).toEqual(['note:pasteOver'])
  })

  test('貼った文字の決まり: `**字**` は太字に、`- ` で始まる行は字のまま', () => {
    const s = setup('<p></p>')
    begin(s, 0, 0, 0)
    s.inplace.paste(1, body([para('a **b** c'), para('- d')]))
    expect(s.ytext.toString()).toBe('<p>a <strong>b</strong> c</p><p>- d</p>')
  })

  test('ほかの人の直しを待たせている: 先に描き直して「もう一度貼ってください」（貼らない）', () => {
    const { A, B, sync } = pair('<p>ab</p>')
    begin(A, 0, 0, 1)
    B.ytext.insert(B.ytext.length, '<p>y</p>')
    sync()
    expect(A.inplace.paste(1, body([para('1'), para('2')]))).toEqual({ kind: 'redraw' })
    expect(A.ytext.toString()).toBe('<p>ab</p><p>y</p>')
    expect(A.log).toContain('note:othersFirstPaste')
    A.inplace.annotate(2)
    expect(A.inplace.resume(2)).toEqual({ seq: 2, el: 0, sel: { run: 0, from: 1, to: 1 } })
  })

  test('取り消しは1回の貼り付けで1歩', () => {
    const s = setup('<p>ab</p>')
    begin(s, 0, 0, 1)
    s.inplace.text({ seq: 1, run: 0, before: 'ab', after: 'aqb' })
    s.inplace.sel(1, 0, 2, 2)
    s.inplace.paste(1, body([para('1'), para('2')]))
    expect(s.ytext.toString()).toBe('<p>aq1</p><p>2b</p>')
    s.inplace.undo()
    expect(s.ytext.toString()).toBe('<p>aqb</p>')
  })
})

describe('後始末（10.6 の f 行）', () => {
  test('f3: `- ` でリストに変わる ∥ その段落を割る → R3 で `- ` の段落に戻る（崩れが残らない）', () => {
    const { A, B, sync } = pair('<p>- ab</p>')
    begin(A, 0, 0, 2)
    expect(A.inplace.key(1, 'rule')).toEqual({ kind: 'redraw' })
    begin(B, 0, 0, 3)
    expect(B.inplace.key(1, 'enter')).toEqual({ kind: 'redraw' })
    sync()
    A.advance(0)
    B.advance(0)
    sync()
    expect(A.ytext.toString()).toBe(B.ytext.toString())
    // 2人の画面が同時に後始末: B は自分の `</p><p>` を消し、A は (2) で `- ` の段落に戻す（10.6 の f3）。
    expect(A.ytext.toString()).toBe('<p>- ab</p>')
  })

  test('f1・f2・f5: 釣り合い、後始末は無い', () => {
    // f1: A が `**cd**` を太字に ∥ B が cd の中に打つ。
    {
      const { A, B, sync } = pair('<p>a **cd**</p>')
      begin(A, 0, 0, 8)
      expect(A.inplace.key(1, 'rule')).toEqual({ kind: 'redraw' })
      B.ytext.insert('<p>a **c'.length, 'Q')
      sync()
      A.advance(0)
      B.advance(0)
      sync()
      expect(A.ytext.toString()).toBe(B.ytext.toString())
      expect(A.ytext.toString()).toBe('<p>a <strong>cQd</strong></p>')
      expect([...A.log, ...B.log].filter((l) => l.startsWith('note'))).toEqual([])
    }
    // f2: A が `- ` でリストに ∥ B がその段落の途中に打つ → 字は項目の中。
    {
      const { A, B, sync } = pair('<p>- abcd</p>')
      begin(A, 0, 0, 2)
      A.inplace.key(1, 'rule')
      B.ytext.insert('<p>- ab'.length, 'Q')
      sync()
      A.advance(0)
      B.advance(0)
      sync()
      expect(A.ytext.toString()).toBe(B.ytext.toString())
      expect(A.ytext.toString()).toBe('<ul><li>abQcd</li></ul>')
    }
    // f5: A が太字つきの文字を貼る ∥ B が同じ位置に打つ → 両方残る。
    {
      const { A, B, sync } = pair('<p>abcd</p>')
      begin(A, 0, 0, 2)
      A.inplace.paste(1, body([{ k: 'p', inl: [{ t: 'X', b: true }] }]))
      B.ytext.insert('<p>ab'.length, 'Q')
      sync()
      A.advance(0)
      B.advance(0)
      sync()
      const out = A.ytext.toString()
      expect(out).toBe(B.ytext.toString())
      expect(['<p>ab<strong>X</strong>Qcd</p>', '<p>abQ<strong>X</strong>cd</p>']).toContain(out)
      expect([...A.log, ...B.log].filter((l) => l.startsWith('note'))).toEqual([])
    }
  })

  test('f4: 段落の途中に3つの段落を貼る ∥ その段落を消す → A が貼った物を消し、知らせる', () => {
    const { A, B, sync } = pair('<p>x</p><p>abcd</p><p>z</p>')
    begin(A, 1, 1, 2)
    A.inplace.paste(1, body([para('1'), para('2'), para('3')]))
    // B は段落を丸ごと消す。
    const src = B.ytext.toString()
    const at = src.indexOf('<p>abcd</p>')
    B.ytext.delete(at, '<p>abcd</p>'.length)
    sync()
    A.advance(0)
    B.advance(0)
    sync()
    expect(A.ytext.toString()).toBe(B.ytext.toString())
    expect(A.ytext.toString()).toBe('<p>x</p><p>z</p>')
    expect(A.log).toContain('note:pasteLost')
  })

  test('f6: 2人が同じ位置に3つずつ貼る → 釣り合い、R1 に当てない（両方残る）', () => {
    const { A, B, sync } = pair('<p>abcd</p>')
    begin(A, 0, 0, 2)
    begin(B, 0, 0, 2)
    A.inplace.paste(1, body([para('1'), para('2'), para('3')]))
    B.inplace.paste(1, body([para('4'), para('5'), para('6')]))
    sync()
    A.advance(0)
    B.advance(0)
    sync()
    const out = A.ytext.toString()
    expect(out).toBe(B.ytext.toString())
    for (const t of ['1', '2', '3', '4', '5', '6']) expect(out).toContain(t)
    expect([...A.log, ...B.log].filter((l) => l === 'note:merged' || l === 'note:pasteLost')).toEqual([])
  })
})
