// 指で触る画面で、ページの枠の高さを中身に合わせる決め方（fit-height.ts）。
import { describe, expect, test } from 'bun:test'
import { FIT_LOOP_REPEATS, FIT_LOOP_WINDOW_MS, FIT_MAX_HEIGHT, FIT_START, type FitState, nextFit } from './fit-height'

/** 測る枠の高さ（画面の高さほど）。 */
const MEASURE = 700

/**
 * runner の動きに見立てて回す: 文書の高さは max(中身, 枠の高さ)、同じ高さは2度知らせない。
 * 枠の高さは、合わせた高さ（合わせていない・やめた時は測る高さ）。
 */
function simulate(content: (frame: number) => number, steps = 60, gap = 16) {
  let state: FitState = FIT_START
  let last: number | null = null
  let tallest = MEASURE
  for (let i = 0; i < steps; i++) {
    const frame = state.height ?? MEASURE
    tallest = Math.max(tallest, frame)
    const doc = Math.max(content(frame), frame)
    if (doc === last) continue
    last = doc
    state = nextFit(state, doc, i * gap)
  }
  return { state, frame: state.height ?? MEASURE, tallest }
}

describe('枠の高さを中身に合わせる', () => {
  test('初めの高さをそのまま使い、上限で切る。おかしな数は捨てる', () => {
    expect(nextFit(FIT_START, 2764.2, 0).height).toBe(2765)
    expect(nextFit(FIT_START, 999_999, 0).height).toBe(FIT_MAX_HEIGHT)
    expect(nextFit(FIT_START, Number.NaN, 0)).toBe(FIT_START)
    expect(nextFit(FIT_START, 0, 0)).toBe(FIT_START)
  })

  test('中身が伸びれば伸ばし、縮めば縮める', () => {
    let s = nextFit(FIT_START, 600, 0)
    s = nextFit(s, 1200, 10)
    expect(s.height).toBe(1200)
    s = nextFit(s, 800, 20)
    expect(s.height).toBe(800)
  })

  test('枠の高さで決まらない中身は、その高さで落ち着く', () => {
    const r = simulate(() => 2764)
    expect(r.state.gaveUp).toBe(false)
    expect(r.frame).toBe(2764)
  })

  test.each([
    ['100vh の見出し＋下に 2000px', (h: number) => h + 2000],
    ['伸びが 1.1 倍ずつ（5vh の余白など）', (h: number) => Math.round(h * 1.1)],
    ['100vh の段が3つ', (h: number) => h * 3],
    ['min-height: 100vh ＋ 余白', (h: number) => h + 16],
  ])('枠の高さで伸びる中身（%s）は、合わせるのをやめ、膨らんだ高さに残さない', (_name, content) => {
    const r = simulate(content)
    expect(r.state.gaveUp).toBe(true)
    expect(r.state.height).toBeNull()
    expect(r.frame).toBe(MEASURE)
    // やめるまでに伸ばしたのは、数えた回数の分だけ（初めの高さ、幅を覚える1回、数える回数）。
    let bound = MEASURE
    for (let i = 0; i < FIT_LOOP_REPEATS + 1; i++) bound = content(bound)
    expect(r.tallest).toBeLessThanOrEqual(Math.min(bound, FIT_MAX_HEIGHT))
  })

  test('やめた後の知らせは受けない（同じ絵の間）', () => {
    let s = nextFit(FIT_START, 600, 0)
    for (let i = 1; i <= FIT_LOOP_REPEATS + 1; i++) s = nextFit(s, (s.height ?? 0) + 100, i * 16)
    expect(s.gaveUp).toBe(true)
    expect(nextFit(s, 900, 5_000)).toBe(s)
  })

  test.each([
    [
      '寸法の無い画像3枚（0.2 秒ごとに +300）',
      [
        [200, 300],
        [400, 300],
        [600, 300],
      ],
    ],
    [
      '書体（+40）の後に画像2枚',
      [
        [100, 40],
        [300, 300],
        [500, 300],
      ],
    ],
    [
      'データを取って一覧を3回足す（0.3 秒ごと）',
      [
        [300, 180],
        [600, 180],
        [900, 180],
      ],
    ],
    [
      '大きさがばらばらの伸びが続く',
      [
        [50, 500],
        [100, 120],
        [150, 90],
        [200, 60],
        [250, 30],
      ],
    ],
  ] as const)('描いた後に伸びる普通のページ（%s）は、輪と見ない', (_name, steps) => {
    let s = nextFit(FIT_START, 1000, 0)
    let want = 1000
    for (const [at, grow] of steps) {
      want += grow
      s = nextFit(s, want, at)
    }
    expect(s.gaveUp).toBe(false)
    expect(s.height).toBe(want)
  })

  test.each([200, 300])('同じ高さ（+300）の画像が %dms ごとに8枚読めても、輪と見ない（スマホ幅のカード1列）', (gap) => {
    let s = nextFit(FIT_START, 1000, 0)
    for (let i = 1; i <= 8; i++) s = nextFit(s, 1000 + 300 * i, i * gap)
    expect(s.gaveUp).toBe(false)
    expect(s.height).toBe(3400)
  })

  test('境目: 枠を変えた直後に同じ幅の伸びが数える回数ちょうど続くと輪、1回足りなければ輪と見ない', () => {
    const run = (n: number) => {
      let s = nextFit(FIT_START, 1000, 0)
      // 1回目は幅を覚えるだけ（数えない）。
      for (let i = 1; i <= n + 1; i++) s = nextFit(s, 1000 + 300 * i, i * 30)
      return s
    }
    expect(run(FIT_LOOP_REPEATS - 1).gaveUp).toBe(false)
    expect(run(FIT_LOOP_REPEATS).gaveUp).toBe(true)
  })

  test('上限で止めた後も、上限より高い知らせが続けば輪と見る', () => {
    const r = simulate((h) => h * 3)
    expect(r.state.gaveUp).toBe(true)
  })

  test('上限より長いだけの中身は、上限で落ち着く', () => {
    const r = simulate(() => 30_000)
    expect(r.state.gaveUp).toBe(false)
    expect(r.frame).toBe(FIT_MAX_HEIGHT)
  })

  test('間が空いた伸び（画像が読めた、開いたなど）は輪と見ない', () => {
    let s = nextFit(FIT_START, 600, 0)
    for (let i = 1; i <= 10; i++) s = nextFit(s, (s.height ?? 0) + 300, i * (FIT_LOOP_WINDOW_MS + 1))
    expect(s.gaveUp).toBe(false)
    expect(s.height).toBe(3600)
  })
})
