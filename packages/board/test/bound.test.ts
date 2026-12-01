// T3b-7c（SPEC v08）: 箱に結びついた文字の位置は、保存の値を信用せず、箱から求める。求め方は Excalidraw 0.18.1 の
// computeBoundTextPosition と同じ。読む口（readElements）と配置の計算（planEdit）が、ずれた保存の値を、箱の中の位置として扱う。
import { describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { boundTextPosition, settleBoundTexts } from '../src/bound'
import { checkLayout } from '../src/check'
import { planEdit } from '../src/edit'
import { bbox, seededRng } from '../src/elements'
import { layoutBoard } from '../src/layout'
import { readBoard } from '../src/read'
import { SAMPLES } from '../src/samples'
import type { BoardElement } from '../src/types'
import { boardKv, putElements, readElements } from '../src/yjs'

const box = (o: Partial<BoardElement> = {}): BoardElement =>
  ({
    id: 'b1',
    type: 'rectangle',
    x: 100,
    y: 200,
    width: 180,
    height: 100,
    angle: 0,
    version: 3,
    versionNonce: 1,
    isDeleted: false,
    index: 'a1',
    boundElements: [{ type: 'text', id: 't1' }],
    ...o,
  }) as BoardElement
const label = (o: Partial<BoardElement> = {}): BoardElement =>
  ({
    id: 't1',
    type: 'text',
    x: 0,
    y: 0,
    width: 60,
    height: 20,
    angle: 0,
    version: 2,
    versionNonce: 2,
    isDeleted: false,
    index: 'a2',
    text: '文字',
    originalText: '文字',
    containerId: 'b1',
    textAlign: 'center',
    verticalAlign: 'middle',
    ...o,
  }) as BoardElement

describe('boundTextPosition（Excalidraw 0.18.1 と同じ求め方）', () => {
  test('四角: 余白 5 の内側で、左右と上下のそろえのとおり', () => {
    const b = box()
    expect(boundTextPosition(b, label())).toEqual({ x: 100 + (180 - 60) / 2, y: 200 + (100 - 20) / 2 })
    expect(boundTextPosition(b, label({ textAlign: 'left', verticalAlign: 'top' }))).toEqual({ x: 105, y: 205 })
    expect(boundTextPosition(b, label({ textAlign: 'right', verticalAlign: 'bottom' }))).toEqual({
      x: 100 + 180 - 5 - 60,
      y: 200 + 100 - 5 - 20,
    })
  })
  test('楕円と菱形は内側の四角。矢印（ラベル）と、ほかの種類は求めない', () => {
    const e = box({ type: 'ellipse', width: 200, height: 100 })
    const ex = 100 + 5 + 100 * (1 - Math.SQRT2 / 2) + (Math.round(100 * Math.SQRT2) - 10 - 60) / 2
    const ey = 200 + 5 + 50 * (1 - Math.SQRT2 / 2) + (Math.round(50 * Math.SQRT2) - 10) / 2 - 10
    const p = boundTextPosition(e, label())!
    expect(p.x).toBeCloseTo(ex, 9)
    expect(p.y).toBeCloseTo(ey, 9)
    const d = boundTextPosition(box({ type: 'diamond', width: 200, height: 100 }), label())!
    expect(d.x).toBeCloseTo(100 + 5 + 50 + (100 - 10 - 60) / 2, 9)
    expect(d.y).toBeCloseTo(200 + 5 + 25 + (50 - 10) / 2 - 10, 9)
    expect(boundTextPosition(box({ type: 'arrow' }), label())).toBeNull()
    expect(boundTextPosition(box({ type: 'frame' }), label())).toBeNull()
    expect(boundTextPosition(box({ width: Number.NaN }), label())).toBeNull()
  })
  test('置く関数（layoutBoard の付箋）が置いた文字は、求めた位置と同じ', () => {
    const els = layoutBoard(SAMPLES.sections!, { rng: seededRng(3), now: 1 }).elements
    let n = 0
    for (const t of els) {
      if (t.type !== 'text' || typeof t.containerId !== 'string') continue
      const b = els.find((e) => e.id === t.containerId)!
      const at = boundTextPosition(b, t)!
      expect(at.x).toBeCloseTo(t.x, 6)
      expect(at.y).toBeCloseTo(t.y, 6)
      n++
    }
    expect(n).toBeGreaterThan(3)
    // だから、読む口を通しても、置いた値は変わらない（同じものが返る）。
    const settled = settleBoundTexts(els)
    expect(settled.filter((e, i) => e !== els[i]).length).toBe(0)
  })
})

describe('settleBoundTexts', () => {
  test('箱の外に残った文字（同時の書き込みで、箱と文字の勝つ値が別の書き込み）を、箱の中に置く。元の並びは変えない', () => {
    const input = [box({ x: 600, y: 900, angle: 0.5 }), label({ x: 120, y: 230 })]
    const frozen = JSON.stringify(input)
    const out = settleBoundTexts(input)
    expect(JSON.stringify(input)).toBe(frozen)
    expect(out[0]).toBe(input[0])
    expect(out[1]).toMatchObject({ x: 600 + 60, y: 900 + 40, angle: 0.5, version: 2, versionNonce: 2 })
  })
  test('置かないもの: 消した文字、消した・無い箱、矢印のラベル、ほかの文字を結びつけた箱、skip の要素', () => {
    const stray = label({ x: 9999, y: 9999 })
    const cases: BoardElement[][] = [
      [box(), label({ x: 9999, y: 9999, isDeleted: true })],
      [box({ isDeleted: true }), stray],
      [stray],
      [box({ type: 'arrow' }), stray],
      [box({ boundElements: [{ type: 'text', id: 'other' }] }), stray],
    ]
    for (const c of cases) expect(settleBoundTexts(c).find((e) => e.id === 't1')).toBe(c.find((e) => e.id === 't1'))
    for (const skip of [new Set(['t1']), new Set(['b1'])])
      expect(settleBoundTexts([box(), stray], { skip })[1]).toBe(stray)
  })
  test('箱の結びつけの一覧から文字が落ちていたら足す（ほかの文字が無いとき）。版の印は変えない', () => {
    for (const refs of [null, [], [{ type: 'arrow', id: 'a9' }]] as const) {
      const out = settleBoundTexts([box({ boundElements: refs as never }), label()])
      expect(out[0]!.boundElements).toEqual([...(refs ?? []), { type: 'text', id: 't1' }])
      expect([out[0]!.version, out[0]!.versionNonce]).toEqual([3, 1])
    }
  })
})

/** 付箋の文字だけが、ずれた値で部屋に残った形（T3b-7c の見本）。 */
function strayDoc(): { doc: Y.Doc; els: BoardElement[]; noteId: string; textId: string; raw: BoardElement } {
  const els = layoutBoard(SAMPLES.sections!, { rng: seededRng(5), now: 1 }).elements
  const doc = new Y.Doc()
  putElements(doc, els)
  const text = els.find((e) => e.type === 'text' && typeof e.containerId === 'string')!
  const raw = { ...text, x: text.x + 2400, y: text.y + 1800, version: Number(text.version) + 1 }
  putElements(doc, [raw])
  return { doc, els, noteId: text.containerId as string, textId: text.id, raw }
}

describe('読む口と配置の計算（判定: ずれた保存の値を、箱の中の位置として扱う）', () => {
  test('readElements は箱から求めた位置を返す。保存の値は変えない（書き込まない）', () => {
    const { doc, els, textId, raw } = strayDoc()
    const sv = Y.encodeStateVector(doc)
    let writes = 0
    doc.on('update', () => writes++)
    const read = readElements(doc).find((e) => e.id === textId)!
    const placed = els.find((e) => e.id === textId)!
    expect(read.x).toBeCloseTo(placed.x, 6)
    expect(read.y).toBeCloseTo(placed.y, 6)
    expect((boardKv(doc).get(textId) as BoardElement).x).toBe(raw.x)
    expect(writes).toBe(0)
    expect(Y.encodeStateVector(doc)).toEqual(sv)
    // 重なりの検査も、箱の中として見る（ずれた文字は、ほかの要素と重ならない）。
    expect(checkLayout(readElements(doc))).toEqual([])
    // 読み取り（board_read の元）は、ずれていない板と同じ（付箋の文字として、同じセクションの中で読む）。
    expect(readBoard(readElements(doc))).toEqual(readBoard(els))
  })

  test('配置の計算: ずれた文字の保存の場所を、空いていないとはみなさない（ずれていない板と同じ所に足す）', () => {
    const { doc, els } = strayDoc()
    const unit = { op: 'add_unit', unit: { type: 'section', title: '次', notes: ['A', 'B'] } } as const
    const clean = planEdit(els, [unit], { rng: seededRng(9), now: 3 })
    const stray = planEdit(readElements(doc, { includeDeleted: true }), [unit], { rng: seededRng(9), now: 3 })
    const frame = (p: typeof clean) => p.puts.find((e) => e.type === 'frame')!
    expect(bbox(frame(stray))).toEqual(bbox(frame(clean)))
  })

  test('配置の計算: 付箋を動かすと、文字は動かした箱の中に書く（ずれた値に足さない）', () => {
    const { doc, noteId, textId } = strayDoc()
    const live = readElements(doc, { includeDeleted: true })
    const note = live.find((e) => e.id === noteId)!
    const plan = planEdit(live, [{ op: 'move', id: noteId, x: note.x + 40, y: note.y + 3000 }], {
      rng: seededRng(2),
      now: 4,
    })
    const movedBox = plan.puts.find((e) => e.id === noteId)
    const movedText = plan.puts.find((e) => e.id === textId)
    // 付箋はセクションの中にあるので、セクションごと動く。どちらにしても、箱と文字は同じだけ動き、文字は箱の中。
    expect(movedBox && movedText).toBeTruthy()
    const at = boundTextPosition(movedBox!, movedText!)!
    expect(movedText!.x).toBeCloseTo(at.x, 6)
    expect(movedText!.y).toBeCloseTo(at.y, 6)
  })
})
