// TG-6: その場で直す受け口（edit.ts）。描き直しをためる・相手の直しの待ち（1.5 秒・60 秒）・入れない時・取り消し。
import { describe, expect, test } from 'bun:test'
import { htmlRuns } from '@app/shared'
import { MAX_HTML_BYTES } from '@app/slides'
import * as Y from 'yjs'
import {
  createInplace,
  HTML_INPLACE,
  type InplaceClock,
  OTHERS_MAX_MS,
  OTHERS_QUIET_MS,
  REJECTED_TEXT_MAX,
} from './edit'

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

function setup(src = '<h1>Hello</h1><p>World</p>') {
  const doc = new Y.Doc()
  const ytext = doc.getText('html:s')
  ytext.insert(0, src)
  const log: string[] = []
  const { clock, advance } = fakeClock()
  const inplace = createInplace(
    ytext,
    {
      rerender: () => log.push('rerender'),
      rejected: (after, reason) => log.push(`rejected:${reason}:${after.length}`),
      others: (on) => log.push(`others:${on}`),
      typed: () => log.push('typed'),
    },
    clock,
  )
  const runOf = (text: string) => htmlRuns(ytext.toString()).findIndex((r) => r.text === text)
  return { doc, ytext, log, inplace, advance, runOf }
}

/** 相手の直し（origin は別）。 */
const theirs = (t: Y.Text, at: number, ins: string) => t.doc?.transact(() => t.insert(at, ins), 'remote')

describe('その場で直す受け口（TG-6）', () => {
  test('annotate は印つきの写しを返し、その seq で書き戻せる', () => {
    const { ytext, inplace, log, runOf } = setup()
    const run = runOf('Hello')
    const html = inplace.annotate(3)
    expect(html).toContain('<!--bp:3:')
    inplace.start()
    expect(inplace.held()).toBe(true)
    inplace.text({ seq: 3, run, before: 'Hello', after: 'Hello!' })
    expect(ytext.toString()).toBe('<h1>Hello!</h1><p>World</p>')
    expect(log).toEqual(['typed'])
    inplace.end()
    expect(inplace.held()).toBe(false)
    expect(log).toEqual(['typed', 'rerender'])
  })

  test('古い seq は入れず、打った文字を 2,000 字まで渡して描き直す', () => {
    const { ytext, inplace, log, runOf } = setup()
    const run = runOf('Hello')
    inplace.annotate(1)
    inplace.start()
    inplace.text({ seq: 0, run, before: 'Hello', after: 'x'.repeat(REJECTED_TEXT_MAX + 50) })
    expect(ytext.toString()).toBe('<h1>Hello</h1><p>World</p>')
    expect(log).toEqual([`rejected:seq:${REJECTED_TEXT_MAX}`, 'rerender'])
    expect(inplace.held()).toBe(false)
  })

  test('相手の直しは印を出し、busy off から 1.5 秒静かになってから描き直す', () => {
    const { ytext, inplace, log, advance } = setup()
    inplace.annotate(1)
    inplace.start()
    inplace.busy(true)
    theirs(ytext, ytext.length, '<p>B</p>')
    expect(log).toEqual(['others:true'])
    advance(10_000)
    expect(log).toEqual(['others:true'])
    inplace.busy(false)
    advance(OTHERS_QUIET_MS - 1)
    expect(log).toEqual(['others:true'])
    inplace.busy(true)
    inplace.busy(false)
    advance(OTHERS_QUIET_MS - 1)
    expect(log).toEqual(['others:true'])
    advance(1)
    expect(log).toEqual(['others:true', 'others:false', 'rerender'])
    expect(inplace.held()).toBe(false)
  })

  test('打ち続けても、相手の直しから 60 秒で描き直す', () => {
    const { ytext, inplace, log, advance, runOf } = setup()
    const run = runOf('Hello')
    inplace.annotate(1)
    inplace.start()
    inplace.busy(true)
    theirs(ytext, 0, '<p>A</p>')
    advance(OTHERS_MAX_MS - 1)
    expect(log).toEqual(['others:true'])
    advance(1)
    expect(log).toEqual(['others:true', 'others:false', 'rerender'])
    // 次の描きが枠に届くまでの間に来た、同じ seq の text も入れる（落とさない）。
    inplace.text({ seq: 1, run, before: 'Hello', after: 'Hello!' })
    expect(ytext.toString()).toBe('<p>A</p><h1>Hello!</h1><p>World</p>')
    expect(log).toEqual(['others:true', 'others:false', 'rerender', 'typed'])
  })

  test('焦点が外れた（text_end）ら、待たずに描き直して印を消す', () => {
    const { ytext, inplace, log } = setup()
    inplace.annotate(1)
    inplace.start()
    theirs(ytext, 0, '<p>A</p>')
    inplace.end()
    expect(log).toEqual(['others:true', 'others:false', 'rerender'])
  })

  test('直していない時の相手の直しは、印を出さない（描き直しは view がする）', () => {
    const { ytext, inplace, log } = setup()
    inplace.annotate(1)
    theirs(ytext, 0, '<p>A</p>')
    expect(log).toEqual([])
  })

  test('取り消しは自分のその場の直しだけを戻し、やり直せる。戻すと描き直す', () => {
    const { ytext, inplace, log, runOf } = setup()
    const run = runOf('Hello')
    inplace.annotate(1)
    inplace.start()
    inplace.text({ seq: 1, run, before: 'Hello', after: 'Hi' })
    theirs(ytext, ytext.length, '<p>B</p>')
    expect(ytext.toString()).toBe('<h1>Hi</h1><p>World</p><p>B</p>')
    expect(inplace.canUndo()).toBe(true)
    log.length = 0
    inplace.undo()
    expect(ytext.toString()).toBe('<h1>Hello</h1><p>World</p><p>B</p>')
    expect(log).toEqual(['others:false', 'rerender'])
    expect(inplace.held()).toBe(false)
    inplace.redo()
    expect(ytext.toString()).toBe('<h1>Hi</h1><p>World</p><p>B</p>')
    // 戻すものが無い時は、何もしない
    inplace.redo()
    expect(log).toEqual(['others:false', 'rerender', 'rerender'])
  })

  test('1回の直しの中の text はまとめて1歩、直しごとに別の歩', () => {
    const { ytext, inplace, runOf } = setup()
    const run = runOf('Hello')
    inplace.annotate(1)
    inplace.start()
    inplace.text({ seq: 1, run, before: 'Hello', after: 'Hello!' })
    inplace.text({ seq: 1, run, before: 'Hello!', after: 'Hello!!' })
    inplace.end()
    inplace.annotate(2)
    inplace.start()
    inplace.text({ seq: 2, run, before: 'Hello!!', after: 'Hello!!?' })
    inplace.end()
    inplace.undo()
    expect(ytext.toString()).toBe('<h1>Hello!!</h1><p>World</p>')
    inplace.undo()
    expect(ytext.toString()).toBe('<h1>Hello</h1><p>World</p>')
  })

  test('ソースの欄の直し（別の origin）は取り消しの対象にしない', () => {
    const { ytext, inplace } = setup()
    ytext.doc?.transact(() => ytext.insert(0, '<p>S</p>'), 'source')
    expect(inplace.canUndo()).toBe(false)
    ytext.doc?.transact(() => ytext.insert(0, '<p>T</p>'), HTML_INPLACE)
    expect(inplace.canUndo()).toBe(true)
  })

  test('destroy の後は何も出さない', () => {
    const { ytext, inplace, log, advance } = setup()
    inplace.annotate(1)
    inplace.start()
    inplace.destroy()
    theirs(ytext, 0, '<p>A</p>')
    advance(OTHERS_MAX_MS)
    expect(log).toEqual([])
  })
})

describe('開きタグの書き戻し（TJ-4）', () => {
  test('writeTag は描いた覚えで書き、1回を取り消しの1歩にする。名前と文字の頭も覚える', () => {
    const { ytext, inplace, log } = setup('<div><h1>Hello</h1><p>World</p></div>')
    inplace.annotate(1)
    expect(inplace.tags(1)?.tags.map((t) => `${t.name}:${t.text}`)).toEqual(['div:Hello World', 'h1:Hello', 'p:World'])
    expect(inplace.tagStart(1, 2)).toBe(ytext.toString().indexOf('<p>'))
    expect(inplace.writeTag(1, 2, { style: { translate: '10px 0px' } }).ok).toBe(true)
    expect(inplace.writeTag(1, 2, { style: { translate: '20px 0px' } }).ok).toBe(true)
    expect(ytext.toString()).toBe('<div><h1>Hello</h1><p style="translate: 20px 0px;">World</p></div>')
    expect(log).toEqual(['typed', 'typed'])
    inplace.undo()
    expect(ytext.toString()).toBe('<div><h1>Hello</h1><p style="translate: 10px 0px;">World</p></div>')
    inplace.undo()
    expect(ytext.toString()).toBe('<div><h1>Hello</h1><p>World</p></div>')
    expect(inplace.writeTag(9, 2, { style: { translate: '1px 0px' } })).toEqual({ ok: false, reason: 'seq' })
  })

  test('直近3つの描きの覚えで書ける（続けて押す間に次の描きを送っても）', () => {
    const { ytext, inplace } = setup('<div><p>A</p></div>')
    inplace.annotate(1)
    inplace.annotate(2)
    inplace.annotate(3)
    expect(inplace.writeTag(1, 1, { style: { width: '10px' } }).ok).toBe(true)
    inplace.annotate(4)
    expect(inplace.writeTag(1, 1, { style: { width: '12px' } })).toEqual({ ok: false, reason: 'seq' })
    expect(ytext.toString()).toBe('<div><p style="width: 10px;">A</p></div>')
  })

  test('hold の間は描き直さず、離した時に描き直す', () => {
    const { inplace, log } = setup()
    inplace.hold(true)
    expect(inplace.held()).toBe(true)
    inplace.hold(true)
    inplace.hold(false)
    expect(inplace.held()).toBe(false)
    expect(log).toEqual(['rerender'])
  })

  test('相手の変更が届いた後、タグの外に残った自分の宣言を消す（取り消しの歩にしない）', () => {
    const { doc, ytext, inplace, advance } = setup('<div><p>B</p></div>')
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    inplace.annotate(1)
    expect(inplace.writeTag(1, 1, { style: { translate: '5px 0px' } }).ok).toBe(true)
    other.getText('html:s').delete('<div>'.length, '<p>B</p>'.length)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'remote')
    expect(ytext.toString()).toContain('translate')
    advance(0)
    expect(ytext.toString()).toBe('<div></div>')
  })
})

describe('要素を丸ごと書く（TJ-5）', () => {
  test('消す・複製・足す・グラフの数字は、それぞれ取り消しの1歩で、描き直しを頼む', () => {
    const chart = '<bp-chart w="400">\nbar\nA,1\n</bp-chart>'
    const { ytext, inplace, log } = setup(`<div><p>A</p><p>B</p></div>${chart}`)
    const start = ytext.toString()
    inplace.annotate(1)
    expect(inplace.lastSeq()).toBe(1)
    // 複製（閉じタグの直後に）。
    expect(inplace.duplicateEl(1, 1, [])).toEqual({ ok: true })
    expect(ytext.toString()).toBe(`<div><p>A</p><p>A</p><p>B</p></div>${chart}`)
    inplace.annotate(2)
    // 消す。
    expect(inplace.removeEl(2, 3, [])).toEqual({ ok: true })
    expect(ytext.toString()).toBe(`<div><p>A</p><p>A</p></div>${chart}`)
    inplace.annotate(3)
    // グラフの数字（属性に触らない）。
    expect(inplace.setChartText(3, 3, 'bar\nA,2')).toEqual({ ok: true })
    expect(ytext.toString()).toBe('<div><p>A</p><p>A</p></div><bp-chart w="400">\nbar\nA,2\n</bp-chart>')
    expect(inplace.setChartText(3, 3, '')).toEqual({ ok: false, reason: 'chart' })
    // 足す（一番外の末尾。印は次の描きの番号）。
    const added = inplace.append('<p>C</p>')
    expect(added).toEqual({ ok: true, el: 4 })
    expect(ytext.toString().endsWith('</bp-chart>\n<p>C</p>\n')).toBe(true)
    expect(log.filter((l) => l === 'rerender')).toHaveLength(4)
    for (let i = 0; i < 4; i += 1) inplace.undo()
    expect(ytext.toString()).toBe(start)
  })

  test('描いた後にほかの人が変えた要素は書かない。一番外が釣り合わない時は足さない', () => {
    const { ytext, inplace } = setup('<div><p>A</p></div>')
    inplace.annotate(1)
    theirs(ytext, '<div><p'.length, ' class="x"')
    theirs(ytext, '<div>'.length, '<p>Z</p>')
    expect(inplace.removeEl(9, 1, []).ok).toBe(false)
    const { inplace: ip2 } = setup('<div><p>A</p>')
    expect(ip2.append('<p>B</p>')).toEqual({ ok: false, reason: 'unbalanced' })
  })

  test('1枚の上限を越える時は書かない（too_big）', () => {
    const { ytext, inplace } = setup(`<p>${'a'.repeat(MAX_HTML_BYTES - 20)}</p>`)
    inplace.annotate(1)
    expect(inplace.duplicateEl(1, 0, [])).toEqual({ ok: false, reason: 'too_big' })
    expect(ytext.toString().length).toBe(MAX_HTML_BYTES - 13)
  })

  test('上限との比べは、置き換えて消える分を引く（上限の近くでグラフを少し伸ばせる）', () => {
    const chart = '<bp-chart w="400">\nbar\nA,1\n</bp-chart>'
    const pad = MAX_HTML_BYTES - 1 - '<p></p>'.length - chart.length
    const { ytext, inplace } = setup(`<p>${'a'.repeat(pad)}</p>${chart}`)
    expect(ytext.toString().length).toBe(MAX_HTML_BYTES - 1)
    inplace.annotate(1)
    expect(inplace.setChartText(1, 1, 'bar\nA,12')).toEqual({ ok: true })
    expect(ytext.toString().length).toBe(MAX_HTML_BYTES)
    inplace.annotate(2)
    expect(inplace.setChartText(2, 1, 'bar\nA,123')).toEqual({ ok: false, reason: 'too_big' })
    expect(ytext.toString().length).toBe(MAX_HTML_BYTES)
  })

  test('丸ごと書いた後、30 秒たっても残りかすの片付けで消さない', () => {
    const { doc, ytext, inplace, advance } = setup('<div><p>A</p></div>')
    inplace.annotate(1)
    expect(inplace.duplicateEl(1, 1, []).ok).toBe(true)
    advance(30_000)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(new Y.Doc()), 'remote')
    theirs(ytext, 0, ' ')
    advance(0)
    expect(ytext.toString()).toBe(' <div><p>A</p><p>A</p></div>')
  })
})
