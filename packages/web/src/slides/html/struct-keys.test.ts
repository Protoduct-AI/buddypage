// TJ-9b: 構造を変えるキーの本体の入口（edit.ts の `sel`・`key`・`resume`、後始末、取り消しの確かめ）。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { createInplace, type InplaceClock, reasonNotice } from './edit'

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

function side(doc: Y.Doc, clockOf = fakeClock()) {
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
    clockOf.clock,
  )
  return { doc, ytext, log, inplace, advance: clockOf.advance }
}

function setup(src: string) {
  const doc = new Y.Doc()
  doc.getText('html:s').insert(0, src)
  return side(doc)
}

/** 2人（同じ文字から）。`sync` で互いの差を渡す。 */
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

describe('構造を変えるキー（TJ-9b）', () => {
  test('項目の中の Enter: 1歩で割り、描き直し、次の項目の頭で直し直す。取り消しは1回で戻る', () => {
    const { ytext, log, inplace } = setup('<ul><li>ab</li></ul>')
    inplace.annotate(1)
    inplace.start(1, 1)
    inplace.sel(1, 0, 1, 1)
    expect(inplace.key(1, 'enter')).toEqual({ kind: 'redraw' })
    expect(ytext.toString()).toBe('<ul><li>a</li><li>b</li></ul>')
    expect(log).toEqual(['rerender'])
    expect(inplace.held()).toBe(false)
    inplace.annotate(2)
    expect(inplace.resume(1)).toBeNull()
    expect(inplace.resume(2)).toEqual({ seq: 2, el: 2, sel: { run: 1, from: 0, to: 0 } })
    expect(inplace.resume(2)).toBeNull()
    inplace.undo()
    expect(ytext.toString()).toBe('<ul><li>ab</li></ul>')
  })

  test('打った後の Enter も、打った字は別の歩（取り消すと割る前に戻り、字は残る）', () => {
    const { ytext, inplace } = setup('<ul><li>ab</li></ul>')
    inplace.annotate(1)
    inplace.start(1, 1)
    inplace.text({ seq: 1, run: 0, before: 'ab', after: 'abc' })
    inplace.sel(1, 0, 3, 3)
    expect(inplace.key(1, 'enter')).toEqual({ kind: 'redraw' })
    expect(ytext.toString()).toBe('<ul><li>abc</li><li></li></ul>')
    inplace.annotate(2)
    expect(inplace.resume(2)).toEqual({ seq: 2, el: 2, sel: { run: 1, from: 0, to: 0 } })
    inplace.undo()
    expect(ytext.toString()).toBe('<ul><li>abc</li></ul>')
  })

  test('空の項目の Backspace は項目を消し、前の項目の末で直し直す', () => {
    const { ytext, inplace } = setup('<ul><li>a</li><li></li></ul>')
    inplace.annotate(1)
    inplace.start(1, 2)
    inplace.sel(1, 1, 0, 0)
    expect(inplace.key(1, 'back_edge')).toEqual({ kind: 'redraw' })
    expect(ytext.toString()).toBe('<ul><li>a</li></ul>')
    inplace.annotate(2)
    expect(inplace.resume(2)).toEqual({ seq: 2, el: 1, sel: { run: 0, from: 1, to: 1 } })
  })

  test('段落の Enter は段落を割る。Shift+Enter は改行', () => {
    const { ytext, inplace } = setup('<p>abcd</p>')
    inplace.annotate(1)
    inplace.start(1, 0)
    inplace.sel(1, 0, 2, 2)
    inplace.key(1, 'enter')
    expect(ytext.toString()).toBe('<p>ab</p><p>cd</p>')
    inplace.annotate(2)
    expect(inplace.resume(2)).toEqual({ seq: 2, el: 1, sel: { run: 1, from: 0, to: 0 } })
    inplace.start(2, 1)
    inplace.sel(2, 1, 1, 1)
    inplace.key(2, 'shift_enter')
    expect(ytext.toString()).toBe('<p>ab</p><p>c<br>d</p>')
  })

  test('Ctrl+B: 選んだ字を太字に、もう一度で外す。幅が無ければ読み上げで断る', () => {
    const { ytext, log, inplace } = setup('<p>abc</p>')
    inplace.annotate(1)
    inplace.start(1, 0)
    inplace.sel(1, 0, 1, 1)
    expect(inplace.key(1, 'bold')).toEqual({ kind: 'none' })
    expect(log).toEqual(['say:needRange'])
    inplace.sel(1, 0, 0, 2)
    expect(inplace.key(1, 'bold')).toEqual({ kind: 'redraw' })
    expect(ytext.toString()).toBe('<p><strong>ab</strong>c</p>')
    inplace.annotate(2)
    expect(inplace.resume(2)?.el).toBe(0)
    inplace.start(2, 0)
    inplace.sel(2, 0, 1, 1)
    inplace.key(2, 'bold')
    expect(ytext.toString()).toBe('<p>abc</p>')
  })

  test('Tab で次のセル（ソースは変えない）。最後のセルでは何もしない', () => {
    const src = '<table><tr><td>a</td><td></td></tr></table>'
    const { ytext, log, inplace } = setup(src)
    inplace.annotate(1)
    inplace.start(1, 2)
    inplace.sel(1, 0, 1, 1)
    expect(inplace.key(1, 'tab')).toEqual({ kind: 'cell', el: 3, sel: { run: 1, from: 0, to: 0 } })
    inplace.start(1, 3)
    inplace.sel(1, 1, 0, 0)
    expect(inplace.key(1, 'tab')).toEqual({ kind: 'none' })
    expect(inplace.key(1, 'shift_tab')).toEqual({ kind: 'cell', el: 2, sel: { run: 0, from: 0, to: 0 } })
    expect(ytext.toString()).toBe(src)
    expect(log).toEqual([])
  })

  test('項目の Tab で下げる。前の項目が無ければ読み上げで断る', () => {
    const { ytext, log, inplace } = setup('<ul><li>a</li><li>b</li></ul>')
    inplace.annotate(1)
    inplace.start(1, 1)
    inplace.sel(1, 0, 0, 0)
    expect(inplace.key(1, 'tab')).toEqual({ kind: 'none' })
    expect(log).toEqual(['say:noPrevItem'])
    inplace.start(1, 2)
    inplace.sel(1, 1, 0, 0)
    expect(inplace.key(1, 'tab')).toEqual({ kind: 'redraw' })
    expect(ytext.toString()).toBe('<ul><li>a<ul><li>b</li></ul></li></ul>')
  })

  test('古い seq・直していない・選びが無い・リンクは何もしない', () => {
    const { ytext, inplace } = setup('<p>abc</p>')
    inplace.annotate(1)
    expect(inplace.key(1, 'enter')).toEqual({ kind: 'none' })
    inplace.start(1, 0)
    expect(inplace.key(1, 'enter')).toEqual({ kind: 'none' })
    inplace.sel(1, 0, 1, 1)
    expect(inplace.key(0, 'enter')).toEqual({ kind: 'none' })
    expect(inplace.key(1, 'link')).toEqual({ kind: 'none' })
    inplace.sel(1, 0, 0, 9)
    expect(inplace.key(1, 'enter')).toEqual({ kind: 'none' })
    expect(ytext.toString()).toBe('<p>abc</p>')
  })

  test('ほかの人の直しがたまっていれば、先に描き直して知らせ、同じ所で直し直す', () => {
    const { ytext, log, inplace } = setup('<p>abc</p>')
    inplace.annotate(1)
    inplace.start(1, 0)
    inplace.sel(1, 0, 2, 2)
    ytext.doc?.transact(() => ytext.insert(0, '<h1>T</h1>'), 'remote')
    expect(inplace.key(1, 'enter')).toEqual({ kind: 'redraw' })
    expect(ytext.toString()).toBe('<h1>T</h1><p>abc</p>')
    expect(log).toContain('note:othersFirst')
    inplace.annotate(2)
    expect(inplace.resume(2)).toEqual({ seq: 2, el: 1, sel: { run: 1, from: 2, to: 2 } })
  })

  test('Esc（text_end）は直し直しを取り消す', () => {
    const { inplace } = setup('<p>abcd</p>')
    inplace.annotate(1)
    inplace.start(1, 0)
    inplace.sel(1, 0, 2, 2)
    inplace.key(1, 'enter')
    inplace.end()
    inplace.annotate(2)
    expect(inplace.resume(2)).toBeNull()
  })

  test('2人が同じ項目を下げる（R1）: 1つにまとめ、知らせる', () => {
    const { A, B, sync } = pair('<ul><li>a</li><li>b</li></ul>')
    for (const s of [A, B]) {
      s.inplace.annotate(1)
      s.inplace.start(1, 2)
      s.inplace.sel(1, 1, 0, 0)
      expect(s.inplace.key(1, 'tab')).toEqual({ kind: 'redraw' })
    }
    sync()
    A.advance(0)
    B.advance(0)
    sync()
    expect(A.ytext.toString()).toBe(B.ytext.toString())
    expect(A.ytext.toString()).toBe('<ul><li>a<ul><li>b</li></ul></li></ul>')
    expect([...A.log, ...B.log].filter((l) => l === 'note:merged').length).toBe(1)
  })

  test('空の項目を消す ∥ その項目に打つ（R4）: 消した人が取り消し、知らせる', () => {
    const { A, B, sync } = pair('<ul><li>a</li><li></li></ul>')
    A.inplace.annotate(1)
    A.inplace.start(1, 2)
    A.inplace.sel(1, 1, 0, 0)
    expect(A.inplace.key(1, 'back_edge')).toEqual({ kind: 'redraw' })
    B.inplace.annotate(1)
    B.inplace.start(1, 2)
    B.inplace.text({ seq: 1, run: 1, before: '', after: 'x' })
    sync()
    A.advance(0)
    B.advance(0)
    sync()
    expect(A.ytext.toString()).toBe(B.ytext.toString())
    expect(A.ytext.toString()).toBe('<ul><li>a</li><li>x</li></ul>')
    expect(A.log).toContain('note:keptRemove')
    B.advance(2000)
    expect(B.log).not.toContain('note:shapeLeft')
  })

  test('R4 の後始末を、打っている間に受けたら、すぐ描き直さず、相手の直しと同じに待つ', () => {
    const { A, B, sync } = pair('<ul><li>a</li><li></li></ul>')
    A.inplace.annotate(1)
    A.inplace.start(1, 2)
    A.inplace.sel(1, 1, 0, 0)
    expect(A.inplace.key(1, 'back_edge')).toEqual({ kind: 'redraw' })
    // 描き直した後、前の項目の末で打ち続けている。
    A.inplace.annotate(2)
    A.inplace.start(2, 1)
    A.inplace.busy(true)
    B.inplace.annotate(1)
    B.inplace.start(1, 2)
    B.inplace.text({ seq: 1, run: 1, before: '', after: 'x' })
    A.log.length = 0
    sync()
    A.advance(0)
    expect(A.ytext.toString()).toBe('<ul><li>a</li><li>x</li></ul>')
    expect(A.log).toContain('note:keptRemove')
    expect(A.log).toContain('others:true')
    expect(A.log).not.toContain('rerender')
    A.inplace.busy(false)
    A.advance(2000)
    expect(A.log).toContain('rerender')
  })

  test('空の項目を消した後に届いた字（R4 の順が逆）: 消された要素には入れない（TG-6 の場合 8 と同じ）', () => {
    const { A, B, sync } = pair('<ul><li>a</li><li></li></ul>')
    A.inplace.annotate(1)
    A.inplace.start(1, 2)
    B.inplace.annotate(1)
    B.inplace.start(1, 2)
    A.inplace.sel(1, 1, 0, 0)
    expect(A.inplace.key(1, 'back_edge')).toEqual({ kind: 'redraw' })
    sync()
    B.inplace.text({ seq: 1, run: 1, before: '', after: 'x' })
    sync()
    A.advance(0)
    B.advance(2000)
    expect(A.ytext.toString()).toBe('<ul><li>a</li></ul>')
    expect(B.ytext.toString()).toBe('<ul><li>a</li></ul>')
    expect(B.log).toContain('rejected:anchor')
  })

  test('決め 2: 自分の打った字が、ほかの人の直しで文字を置けない所に出たら、触らず知らせる', () => {
    const { A, B, sync } = pair('<ul><li>ab</li></ul>')
    A.inplace.annotate(1)
    A.inplace.start(1, 1)
    A.inplace.text({ seq: 1, run: 0, before: 'ab', after: 'Xab' })
    B.ytext.doc?.transact(() => B.ytext.delete(4, 4), 'b')
    sync()
    A.advance(0)
    expect(A.ytext.toString()).toBe('<ul>Xab</li></ul>')
    // 出てすぐは待つ（R4 の取り消しで戻ることがある）。出たままなら知らせる。
    expect(A.log).not.toContain('note:shapeLeft')
    A.advance(1500)
    expect(A.log).toContain('note:shapeLeft')
  })
})

describe('断りの知らせ（9.4）', () => {
  test('理由 → 読み上げ・見える1行', () => {
    expect(reasonNotice('list_shape')).toEqual({ say: 'listShape' })
    expect(reasonNotice('outdent_shape')).toEqual({ say: 'listShape' })
    expect(reasonNotice('table_uneven')).toEqual({ say: 'tableShape' })
    expect(reasonNotice('level_max')).toEqual({ say: 'levelMax' })
    expect(reasonNotice('cross_runs')).toEqual({ say: 'crossRuns' })
    expect(reasonNotice('check')).toEqual({ note: 'check' })
    expect(reasonNotice('none')).toEqual({})
    expect(reasonNotice('in_code')).toEqual({ say: 'check' })
  })
})
