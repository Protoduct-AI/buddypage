// 配置: 見本の頼み方（7種）すべてで、要素の外枠が重ならず（セクションとその中身などは除く）、文字が入れ物から
// はみ出さない。文字の幅は、見積もりと、書体のファイルの実測3つ（Inter が先、Noto Sans JP が先、Helvetica と同じ幅）で
// 確かめる。試作C の test/layout.test.ts（合格条件2、検査が落ちるべきときに落ちる）を移した。
import { describe, expect, test } from 'bun:test'
import { checkLayout } from '../src/check'
import { FONT_FAMILY_BODY, seededRng } from '../src/elements'
import { layoutBoard } from '../src/layout'
import { BoardRequestError } from '../src/request'
import { checkElement, semOf } from '../src/rules'
import { SAMPLES } from '../src/samples'
import type { BoardElement, BoardRequest } from '../src/types'
import { allProblems } from './helpers/problems'
import { interFirst } from './helpers/reference'

function build(req: BoardRequest, seed = 7): BoardElement[] {
  return layoutBoard(req, { rng: seededRng(seed), now: 1 }).elements
}

/** 要素の形が、Excalidraw に渡せて、部屋の決まりに合うものか。 */
function expectWellFormed(els: BoardElement[]): void {
  const ids = new Set<string>()
  const byId = new Map(els.map((e) => [e.id, e]))
  let lastIndex = ''
  for (const e of els) {
    expect(checkElement(e, e.id)).toEqual([])
    expect(ids.has(e.id)).toBe(false)
    ids.add(e.id)
    expect(e.width).toBeGreaterThanOrEqual(0)
    expect(e.height).toBeGreaterThanOrEqual(0)
    // 重なりの順の印は、並びの順に大きくなる
    expect(typeof e.index).toBe('string')
    expect(e.index! > lastIndex).toBe(true)
    lastIndex = e.index!
    expect(e.roughness).toBe(0)
    expect(semOf(e) === null).toBe(false)
    if (e.type === 'text') {
      expect(e.text!.length).toBeGreaterThan(0)
      // サーバーが作る文字は、決めた書体の番号だけ（R8）
      expect(e.fontFamily).toBe(FONT_FAMILY_BODY)
      if (e.containerId) {
        const c = byId.get(e.containerId)!
        expect(c === undefined).toBe(false)
        expect(c.boundElements!.some((b) => b.id === e.id && b.type === 'text')).toBe(true)
      }
    }
    if (e.type === 'arrow') {
      for (const b of [e.startBinding!, e.endBinding!]) {
        const target = byId.get(b.elementId)!
        expect(target === undefined).toBe(false)
        expect(target.boundElements!.some((x) => x.id === e.id && x.type === 'arrow')).toBe(true)
      }
    }
    if (e.frameId) {
      const frame = byId.get(e.frameId)!
      expect(frame.type).toBe('frame')
      // フレームの中身は、フレームより後ろ（下の層）
      expect(e.index! < frame.index!).toBe(true)
    }
  }
}

describe('見本の頼み方（7種）で、重ならず、はみ出さない', () => {
  test('見本は7種ある', () => {
    expect(Object.keys(SAMPLES)).toEqual(['sections', 'flow', 'timeline', 'mixed', 'big50', 'longText', 'english'])
  })

  for (const [name, req] of Object.entries(SAMPLES)) {
    test(`見本「${name}」: 外枠の重なり0、文字のはみ出し0（見積もりと実測3つ）、要素は決まりに合う`, () => {
      const els = build(req)
      expectWellFormed(els)
      expect(allProblems(els)).toEqual([])
    })
  }

  test('付箋50枚の見本には、付箋が50枚、セクションが5つある', () => {
    const els = build(SAMPLES.big50!)
    expect(els.filter((e) => semOf(e)?.kind === 'note').length).toBe(50)
    expect(els.filter((e) => e.type === 'frame').length).toBe(5)
  })

  test('並べ方のヒント（横並び・縦並び・格子）が効く', () => {
    const units = Array.from({ length: 4 }, (_, i) => ({
      type: 'section' as const,
      id: `s${i}`,
      title: `S${i}`,
      notes: ['a', 'b'],
    }))
    const frames = (layout: BoardRequest['layout']) =>
      build({ layout, units })
        .filter((e) => e.type === 'frame')
        .sort((a, b) => a.id.localeCompare(b.id))
    const row = frames({ type: 'row' })
    expect(new Set(row.map((f) => f.y)).size).toBe(1)
    const col = frames({ type: 'column' })
    expect(new Set(col.map((f) => f.x)).size).toBe(1)
    const grid = frames({ type: 'grid', columns: 2 })
    expect(new Set(grid.map((f) => f.x)).size).toBe(2)
    expect(new Set(grid.map((f) => f.y)).size).toBe(2)
    for (const layout of [{ type: 'row' as const }, { type: 'column' as const }, { type: 'grid' as const, columns: 3 }])
      expect(allProblems(build({ layout, units }))).toEqual([])
  })

  test('同じ種からは、同じ配置ができる', () => {
    expect(JSON.stringify(build(SAMPLES.mixed!, 3))).toBe(JSON.stringify(build(SAMPLES.mixed!, 3)))
  })

  test('位置と大きさは受けない（書いても読まない）', () => {
    const a = build({ units: [{ type: 'note', id: 'n', text: '同じ付箋' }] })
    const b = build({
      units: [{ type: 'note', id: 'n', text: '同じ付箋', x: 900, y: -40, width: 9, height: 9 } as never],
    })
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  })

  test('でたらめな長さの文（日本語・英数字・記号・絵文字のまぜこぜ）で、重ならず、はみ出さない', () => {
    const rng = seededRng(42)
    const pool = [
      '棚の番号',
      '在庫',
      'を',
      '、',
      '。',
      '（',
      '）',
      'ABC',
      ' ',
      'inventory',
      '2026-11-24',
      'https://example.com/a/b',
      'ｶﾀｶﾅ',
      '…',
      '！？',
      '👍',
      'é',
      'W',
      '１２３',
      'ー',
      'ゃ',
      '「',
      '」',
      ' and ',
      '*',
      '1️⃣',
      '©️',
      '🇯🇵',
      '👨‍👩‍👧',
      'fi',
      'Tr',
      '"*"',
      '#',
      '->',
    ]
    const text = (max: number) => {
      let s = ''
      const n = 1 + (rng.int() % max)
      for (let i = 0; i < n; i++) s += pool[rng.int() % pool.length]
      return s.trim() === '' ? '空' : s
    }
    for (let round = 0; round < 12; round++) {
      const req: BoardRequest = {
        title: text(8),
        units: [
          { type: 'section', title: text(6), notes: Array.from({ length: 8 }, () => text(30)) },
          {
            type: 'flow',
            title: text(4),
            wrap: 3,
            steps: Array.from({ length: 5 }, () => ({ text: text(12), label: text(4) })),
          },
          {
            type: 'timeline',
            wrap: 3,
            items: Array.from({ length: 4 }, () => ({ date: text(2), title: text(10), owner: text(2) })),
          },
          { type: 'text', text: text(40), width: 300 },
          { type: 'note', text: text(20) },
        ],
      }
      const els = build(req, round)
      expect(allProblems(els)).toEqual([])
    }
  })

  test('絵文字を多く含む付箋も、はみ出さない', () => {
    const req: BoardRequest = {
      units: [
        {
          type: 'section',
          title: '絵文字 🎉',
          notes: [
            '👍👍👍👍👍👍👍👍👍👍👍👍',
            '1️⃣ #️⃣ ©️ ™️ ⏰ ▶️ 1️⃣ #️⃣ ©️ ™️ ⏰ ▶️',
            '🇯🇵🇺🇸🇫🇷 👍🏽 👨‍👩‍👧 が来た',
            'OK✅ NG❌ 🙆‍♀️🙅‍♂️ ここまで',
          ],
        },
        { type: 'note', text: '🎂'.repeat(40) },
      ],
    }
    expect(allProblems(build(req))).toEqual([])
  })

  test('形の違う頼み方は、直し方つきで断る（配置しない）', () => {
    for (const bad of [
      { units: 'x' },
      { units: [{ type: 'flow', steps: [] }] },
      { units: [{ type: 'note', text: 5 }] },
      { units: [{ type: 'note', text: 'あ'.repeat(2001) }] },
      { units: [{ type: 'hologram' }] },
    ]) {
      let err: unknown = null
      try {
        layoutBoard(bad)
      } catch (e) {
        err = e
      }
      expect(err instanceof BoardRequestError).toBe(true)
      expect((err as BoardRequestError).fix.length).toBeGreaterThan(0)
    }
  })
})

describe('検査が、落ちるべきときに落ちる（配置をわざと壊す）', () => {
  const good = () => build(SAMPLES.sections!)
  const kinds = (els: BoardElement[]) => new Set(checkLayout(els, interFirst).map((p) => p.kind))

  test('付箋を隣の付箋の上にずらすと「重なり」が出る', () => {
    const els = good()
    const notes = els.filter((e) => semOf(e)?.kind === 'note')
    notes[1]!.x = notes[0]!.x + 20
    expect(kinds(els).has('overlap')).toBe(true)
  })
  test('セクションを隣のセクションに寄せると「重なり」が出る（並べる間をつめすぎた形）', () => {
    const els = good()
    const frames = els.filter((e) => e.type === 'frame')
    frames[1]!.x = frames[0]!.x + frames[0]!.width - 1
    expect(kinds(els).has('overlap')).toBe(true)
  })
  test('文を長くして、折り返しも大きさも直さないと「はみ出し」が出る', () => {
    const els = good()
    const t = els.find((e) => semOf(e)?.kind === 'note-text')!
    t.text = '折り返しを直さずに、とても長い1行をそのまま入れてしまった'
    expect(kinds(els).has('text-wider-than-box')).toBe(true)
  })
  test('行を増やして、高さを直さないと「はみ出し」が出る', () => {
    const els = good()
    const t = els.find((e) => semOf(e)?.kind === 'note-text')!
    t.text = '1\n2\n3\n4\n5\n6\n7\n8'
    expect(kinds(els).has('text-taller-than-box')).toBe(true)
  })
  test('箱を小さくすると「入れ物の外」が出る', () => {
    const els = good()
    const n = els.find((e) => semOf(e)?.kind === 'note')!
    n.width = 60
    expect(kinds(els).has('text-outside-container')).toBe(true)
  })
  test('付箋をセクションの外に出すと「枠の外」が出る', () => {
    const els = good()
    const n = els.find((e) => semOf(e)?.kind === 'note')!
    n.y -= 400
    expect(kinds(els).has('outside-frame')).toBe(true)
  })
  test('実際の書体が表より3割広かったら、見本ではみ出しが出る（はみ出し0 は、物差しが効いた上での結果）', () => {
    const wider = (line: string, size: number, family: number) => interFirst(line, size, family) * 1.3
    let found = 0
    for (const req of Object.values(SAMPLES)) found += checkLayout(build(req), wider).length
    expect(found).toBeGreaterThan(0)
  })
  test('幅を英字の式（1文字 0.6 × 文字の大きさ。flaredraw の手引き）で見積もると、日本語ではみ出す', () => {
    // flaredraw の ELEMENT_GUIDE の式で箱を作ったつもりの文字（試作C の 8.1。コードは写していない）
    const text = '棚の番号が店ごとに違う'
    const guideWidth = [...text].length * 16 * 0.6 + 20
    expect(interFirst(text, 16, 2)).toBeGreaterThan(guideWidth)
  })
})
