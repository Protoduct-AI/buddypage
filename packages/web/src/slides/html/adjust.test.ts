// TJ-4: 微調整の本体の決まり（adjust.ts）。元の値を1回だけ写し取る・書く宣言・取っ手・揃え・名前・続けて押すキー。
import { describe, expect, test } from 'bun:test'
import type { ElBox } from '@app/content/slide/protocol'
import { isAdjustDecl, markedTags } from '@app/shared'
import {
  ADJUST_QUIET_MS,
  type AdjustWriteResult,
  alignRect,
  cannotMove,
  createAdjustSession,
  elementKind,
  elementTexts,
  type Grab,
  grabOf,
  isSelectable,
  planAdjust,
  readInline,
  resizeRect,
  REMEASURE_MS,
  REMEASURE_TRIES,
  createRemeasure,
  unmeasured,
} from './adjust'

const box = (over: Partial<ElBox> = {}): ElBox => ({
  el: 1,
  n: 1,
  up: 0,
  inside: [],
  x: 100,
  y: 50,
  w: 200,
  h: 40,
  lw: 200,
  lh: 40,
  d: 'block',
  sx: 1,
  sy: 1,
  tr: [0, 0],
  pos: 'static',
  z: null,
  pf: 'other',
  fs: 16,
  c: '#000000',
  bg: null,
  txt: true,
  anch: false,
  ...over,
})

const grab = (b: ElBox, src = '<div>x</div>') => {
  const g = grabOf(0, b, readInline(src, 0))
  if ('reason' in g) throw new Error(g.reason)
  return g
}

describe('選べる・動かせる（4.3）', () => {
  test('インライン・描かれていない・印が2つ・401 個めは選べない。表の中は選べるが動かせない。回転は動かせない', () => {
    expect(isSelectable(box())).toBe(true)
    expect(isSelectable(box({ d: 'inline' }))).toBe(false)
    expect(isSelectable(box({ d: 'none' }))).toBe(false)
    expect(isSelectable(box({ n: 2 }))).toBe(false)
    expect(isSelectable(box({ el: 400 }))).toBe(false)
    expect(isSelectable(box({ d: 'cell' }))).toBe(true)
    expect(cannotMove(box({ d: 'cell' }))).toBe('kind')
    expect(cannotMove(box({ sx: 0, sy: 0 }))).toBe('rotated')
    expect(cannotMove(box({ n: 0 }))).toBe('many')
    expect(cannotMove(box())).toBeNull()
  })

  test('style が読めない・translate が px 2つでない・計算した translate が読めない時は動かせない', () => {
    expect(grabOf(0, box(), readInline('<div style="color: red; {">', 0))).toEqual({ reason: 'style' })
    expect(grabOf(0, box(), readInline("<div style='translate: 10%'>", 0))).toEqual({ reason: 'style' })
    expect(grabOf(0, box({ tr: null }), readInline('<div>', 0))).toEqual({ reason: 'style' })
    expect(grabOf(0, box(), readInline('<div class=a>', 0))).toEqual({ reason: 'style' })
  })
})

describe('元の値と書く宣言（5.2）', () => {
  test('インラインの translate を元にし、無ければ枠の計算した値。祖先の拡大で割る', () => {
    const g = grab(box({ sx: 2, sy: 2 }), '<div style="translate: 10px 5px;">')
    expect(g.base).toEqual({ kind: 'translate', x: 10, y: 5 })
    const p = planAdjust(g, { ...g.box, x: g.box.x + 80, y: g.box.y - 20 }, { pos: true, w: false, h: false })
    expect(p.style).toEqual({ translate: '50px -5px' })
    expect(p.set).toEqual({ translate: [50, -5] })
    expect(p.rect.x).toBe(180)
    const g2 = grab(box({ tr: [3, 4] }))
    expect(planAdjust(g2, { ...g2.box, x: 101 }, { pos: true, w: false, h: false }).style).toEqual({
      translate: '4px 4px',
    })
  })

  test('自由に置いた物（absolute と px の left・top）は left・top を書く。position は書かない', () => {
    const g = grab(box({ pos: 'absolute' }), '<div style="position: absolute; left: 100px; top: 50px;">')
    const p = planAdjust(g, { ...g.box, x: 180, y: 70 }, { pos: true, w: false, h: false })
    expect(p.style).toEqual({ left: '180px', top: '70px' })
    expect(Object.keys(p.style)).not.toContain('position')
  })

  test('流れの中の要素は、どの操作でも position を書かない', () => {
    const g = grab(box())
    const all = planAdjust(g, { x: 10, y: 10, w: 300, h: 90 }, { pos: true, w: true, h: true })
    expect(Object.keys(all.style).sort()).toEqual(['box-sizing', 'height', 'translate', 'width'])
  })

  test('大きさ: 片方だけ変えたら片方だけ。flex の横並びなら幅に flex: none、縦並びなら高さに', () => {
    const row = grab(box({ pf: 'row' }))
    expect(planAdjust(row, { ...row.box, w: 320 }, { pos: false, w: true, h: false }).style).toEqual({
      width: '320px',
      'box-sizing': 'border-box',
      flex: 'none',
    })
    expect(planAdjust(row, { ...row.box, h: 60 }, { pos: false, w: false, h: true }).style).toEqual({
      height: '60px',
      'box-sizing': 'border-box',
    })
    const col = grab(box({ pf: 'col' }))
    expect(planAdjust(col, { ...col.box, h: 60 }, { pos: false, w: false, h: true }).style.flex).toBe('none')
  })

  test('グラフ（bp-chart）の大きさは属性 w・h に、整数で範囲の中。style の幅・box-sizing・flex は書かない', () => {
    const g = grabOf(0, box({ pf: 'row', w: 400, h: 300, lw: 400, lh: 300 }), readInline('<bp-chart>', 0), true)
    if ('reason' in g) throw new Error(g.reason)
    const p = planAdjust(g, { ...g.box, w: 480.6, h: 9999 }, { pos: false, w: true, h: true })
    expect(p.attrs).toEqual({ w: '481', h: '720' })
    expect(p.style).toEqual({})
    const small = planAdjust(g, { ...g.box, w: 10, h: 10 }, { pos: false, w: true, h: true })
    expect(small.attrs).toEqual({ w: '80', h: '60' })
    // 動かすのは translate のまま。
    expect(planAdjust(g, { ...g.box, x: g.box.x + 20 }, { pos: true, w: false, h: false })).toMatchObject({
      style: { translate: '20px 0px' },
      attrs: {},
    })
  })

  test('見えている大きさは、並びの上の大きさに直して書く（祖先の拡大・自分の変形の分）', () => {
    const g = grab(box({ w: 400, h: 80, lw: 200, lh: 40, sx: 2, sy: 2 }))
    expect(planAdjust(g, { ...g.box, w: 500 }, { pos: false, w: true, h: false }).style.width).toBe('250px')
  })

  test('範囲で丸め、小数は1けた。書く宣言は最後の門を通る', () => {
    const g = grab(box())
    const p = planAdjust(g, { x: 99999, y: -0.04 + 50, w: 1, h: 99999 }, { pos: true, w: true, h: true })
    expect(p.style.translate).toBe('4000px 0px')
    expect(p.style.width).toBe('4px')
    expect(p.style.height).toBe('2560px')
    for (const [k, v] of Object.entries(p.style)) expect(isAdjustDecl(k, v)).toBe(true)
    const f = grab(box(), '<div style="position: absolute; left: 0px; top: 0px">')
    expect(planAdjust(f, { ...f.box, x: -99999 }, { pos: true, w: false, h: false }).style.left).toBe('-1280px')
  })
})

describe('取っ手と揃え', () => {
  const start = { x: 100, y: 100, w: 200, h: 100 }
  test('右下は大きさだけ、左上は位置も変える', () => {
    expect(resizeRect(start, 'se', 20, 10, false)).toEqual({
      rect: { x: 100, y: 100, w: 220, h: 110 },
      changed: { pos: false, w: true, h: true },
    })
    expect(resizeRect(start, 'nw', 20, 10, false)).toEqual({
      rect: { x: 120, y: 110, w: 180, h: 90 },
      changed: { pos: true, w: true, h: true },
    })
    expect(resizeRect(start, 'e', 20, 99, false).changed).toEqual({ pos: false, w: true, h: false })
  })
  test('Shift で縦横の比を保つ。小さくしすぎない', () => {
    expect(resizeRect(start, 'se', 100, 0, true).rect).toEqual({ x: 100, y: 100, w: 300, h: 150 })
    expect(resizeRect(start, 'e', 100, 0, true)).toEqual({
      rect: { x: 100, y: 100, w: 300, h: 150 },
      changed: { pos: false, w: true, h: true },
    })
    expect(resizeRect(start, 'w', 500, 0, false, { w: 4, h: 4 }).rect).toEqual({ x: 296, y: 100, w: 4, h: 100 })
  })
  test('スライドへの揃え', () => {
    const r = { x: 10, y: 10, w: 280, h: 120 }
    expect(alignRect(r, 'left').x).toBe(0)
    expect(alignRect(r, 'center').x).toBe(500)
    expect(alignRect(r, 'right').x).toBe(1000)
    expect(alignRect(r, 'top').y).toBe(0)
    expect(alignRect(r, 'middle').y).toBe(300)
    expect(alignRect(r, 'bottom').y).toBe(600)
  })
})

describe('名前（本体がソースから作る）', () => {
  test('種類と、中の文字の頭 40 字（参照を解き、空白をまとめる）', () => {
    const src =
      '<div class="card"><h2>月別&amp;売上</h2>\n  <p>とても<b>長い</b>本文。0123456789012345678901234567890123456789</p><img src="a" alt=""><bp-chart w="640">x</bp-chart></div>'
    const tags = markedTags(src)
    const texts = elementTexts(src, tags)
    expect(tags.map((t) => elementKind(t.name))).toEqual(['box', 'heading', 'paragraph', 'box', 'image', 'chart'])
    expect(texts[1]).toBe('月別&売上')
    expect(texts[2]).toHaveLength(40)
    expect(texts[2]?.startsWith('とても 長い 本文。')).toBe(true)
    expect(texts[0]?.startsWith('月別&売上 とても')).toBe(true)
    expect(texts[4]).toBe('')
    expect(texts[5]).toBe('')
  })
})

describe('続けて動かす（量が積み上がらない）', () => {
  const setup = () => {
    const log: string[] = []
    const timers: Array<{ fn: () => void; at: number } | null> = []
    let now = 0
    const writes: Array<Record<string, string>> = []
    const attrWrites: Array<Record<string, string>> = []
    const s = createAdjustSession({
      preview: (el, set) => log.push(`preview ${el} ${JSON.stringify(set ?? null)}`),
      write: (_g, change): AdjustWriteResult => {
        writes.push(change.style)
        attrWrites.push(change.attrs)
        return { ok: true }
      },
      hold: (on) => log.push(`hold ${on}`),
      clock: {
        setTimeout: (fn, ms) => timers.push({ fn, at: now + ms }) - 1,
        clearTimeout: (id) => {
          timers[id as number] = null
        },
      },
    })
    const tick = (ms: number) => {
      now += ms
      for (const [i, t] of timers.entries())
        if (t && t.at <= now) {
          timers[i] = null
          t.fn()
        }
    }
    return { s, log, writes, attrWrites, tick }
  }

  test('80 px 引くと 80 px。途中の layout（仮の見た目の後）を元にしない', () => {
    const { s, writes } = setup()
    const g = grab(box())
    s.begin(g)
    for (let d = 10; d <= 80; d += 10) s.move({ ...g.box, x: g.box.x + d }, { pos: true })
    s.commit()
    expect(writes).toEqual([{ translate: '80px 0px' }])
  })

  test('キーを続けて押すと、静かになってから1回だけ書く。2回目のまとまりは、書いた値から始める', () => {
    const { s, writes, tick, log } = setup()
    let g: Grab = grab(box())
    const right = (n: number) => (r: { x: number; y: number; w: number; h: number }) => ({
      rect: { ...r, x: r.x + n },
      changed: { pos: true },
    })
    for (let i = 0; i < 8; i++) {
      s.nudge(() => g, right(10))
      tick(100)
    }
    expect(writes).toEqual([])
    tick(ADJUST_QUIET_MS)
    expect(writes).toEqual([{ translate: '80px 0px' }])
    expect(log.filter((l) => l.startsWith('hold'))).toEqual(['hold true', 'hold false'])
    // 次のまとまり: ソースの値（80px）と、描き直した後の箱から写し直す。
    g = grab(box({ x: 180, tr: [80, 0] }), '<div style="translate: 80px 0px;">')
    s.nudge(() => g, right(1))
    tick(ADJUST_QUIET_MS)
    expect(writes[1]).toEqual({ translate: '81px 0px' })
  })

  test('ほかの要素を動かし始めたら、前の要素を先に書く。やめたら書かず、仮の見た目を消す', () => {
    const { s, writes, log } = setup()
    const a = grab(box({ el: 1 }))
    const b = grab(box({ el: 2 }))
    s.begin(a)
    s.move({ ...a.box, y: a.box.y + 5 }, { pos: true })
    s.begin(b)
    expect(writes).toEqual([{ translate: '0px 5px' }])
    s.move({ ...b.box, x: 0 }, { pos: true })
    s.cancel()
    expect(writes).toHaveLength(1)
    expect(log.at(-2)).toBe('preview null null')
    expect(s.active()).toBeNull()
  })

  test('グラフの大きさは attrs で書く。片付けは仮の見た目を消し、描き直しの止めを解く', () => {
    const { s, writes, attrWrites, log } = setup()
    const g = grabOf(0, box(), readInline('<bp-chart>', 0), true)
    if ('reason' in g) throw new Error(g.reason)
    s.begin(g)
    s.move({ ...g.box, w: 300 }, { pos: false, w: true, h: false })
    s.commit()
    expect(writes).toEqual([{}])
    expect(attrWrites).toEqual([{ w: '300' }])
    s.nudge(
      () => g,
      (r) => ({ rect: { ...r, x: r.x + 1 }, changed: { pos: true } }),
    )
    log.length = 0
    s.destroy()
    expect(log).toEqual(['preview null null', 'hold false'])
    expect(writes).toHaveLength(1)
  })
})

describe('unmeasured', () => {
  test('全部が 0×0 の位置 0 なら、測り直す', () => {
    const z = { x: 0, y: 0, w: 0, h: 0 }
    expect(unmeasured([box({ el: 0, ...z }), box({ el: 1, ...z })])).toBe(true)
  })
  test('1つでも測れていれば、空の一覧も、測り直さない', () => {
    expect(unmeasured([box({ el: 0, x: 0, y: 0, w: 0, h: 0 }), box()])).toBe(false)
    expect(unmeasured([])).toBe(false)
  })
})

describe('createRemeasure（TJ-4 の引き継ぎ）', () => {
  const zero = { x: 0, y: 0, w: 0, h: 0 }
  // 手で進める時計。
  const clock = () => {
    let now = 0
    let next = 1
    const due = new Map<number, { at: number; fn: () => void }>()
    const set = ((fn: () => void, ms: number) => {
      const id = next++
      due.set(id, { at: now + ms, fn })
      return id
    }) as unknown as typeof setTimeout
    const clear = ((id: number) => {
      due.delete(id)
    }) as unknown as typeof clearTimeout
    const advance = (ms: number) => {
      now += ms
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue
        due.delete(id)
        t.fn()
      }
    }
    return { set, clear, advance, pending: () => due.size }
  }

  test('全部 0×0 なら待って頼む。待ちは倍に。8 回で止める', () => {
    const c = clock()
    const asked: number[] = []
    const r = createRemeasure((seq) => asked.push(seq), c)
    const items = [box({ el: 0, ...zero })]
    for (let i = 0; i < REMEASURE_TRIES; i++) {
      r.layout(5, items)
      c.advance(REMEASURE_MS * 2 ** i - 1)
      expect(asked.length).toBe(i)
      c.advance(1)
      expect(asked.length).toBe(i + 1)
    }
    r.layout(5, items)
    expect(c.pending()).toBe(0)
    expect(asked).toEqual(Array(REMEASURE_TRIES).fill(5))
  })

  test('描き（seq）が変われば数え直す。測れた箱が来ても数え直して、待ちを止める', () => {
    const c = clock()
    const asked: number[] = []
    const r = createRemeasure((seq) => asked.push(seq), c)
    const items = [box({ el: 0, ...zero })]
    for (let i = 0; i < REMEASURE_TRIES; i++) {
      r.layout(1, items)
      c.advance(REMEASURE_MS * 2 ** i)
    }
    r.layout(1, items)
    expect(c.pending()).toBe(0)
    // 次の描き: 最初の待ちから。
    r.layout(2, items)
    c.advance(REMEASURE_MS)
    expect(asked.at(-1)).toBe(2)
    r.layout(2, items)
    r.layout(2, [box()])
    expect(c.pending()).toBe(0)
    r.layout(2, items)
    c.advance(REMEASURE_MS)
    expect(asked.filter((s) => s === 2).length).toBe(2)
  })

  test('cancel（人が仮の見た目を当てた）なら頼まない', () => {
    const c = clock()
    const asked: number[] = []
    const r = createRemeasure((seq) => asked.push(seq), c)
    r.layout(3, [box({ el: 0, ...zero })])
    r.cancel()
    c.advance(REMEASURE_MS * 10)
    expect(asked).toEqual([])
  })
})
