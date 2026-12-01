// 速さのテストの測り方（TF-2。SPEC v08 2e 章の E3）: 掛かった秒ではなく、**増え方**で見る。同じ作業を、大きさ n と
// n × factor で測り、手間の比（大きい方 ÷ 小さい方）を返す。機械が重くても、両方が同じだけ遅くなるので、比は変わらない。
// - 小さい方と大きい方を、交互に rounds 回ずつ測り、それぞれいちばん速い回を使う（重さのゆれは、遅くする向きにしか効かない）。
// - 1回の測りは、下ごしらえ（`make`）を済ませ、ごみ集めを終えてから、作業（`make` の返す関数）だけを測る。
// - 1回の測りで作業を batch 回くり返す（1回が数 ms だと、時計と割り込みのゆれが比を動かすため）。
// 例: 1回たどる作りなら、大きさを倍にすると比は約 2。キーごとにたどる作り（2乗）なら約 4。

export interface Growth {
  /** 大きい方の手間 ÷ 小さい方の手間。 */
  ratio: number
  /** それぞれのいちばん速い回（ms。報告と、落ちたときの手がかり）。 */
  small: number
  large: number
}

/** 下ごしらえをして、測る作業を返す（呼ぶたびに新しい下ごしらえ。同じ文書に2回当てない）。 */
export type Make = () => () => void

const collect = () => (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true)

function measure(make: Make, batch: number): number {
  const jobs = Array.from({ length: batch }, make)
  collect()
  const t0 = performance.now()
  for (const job of jobs) job()
  return performance.now() - t0
}

/** @param prepare 大きさを受け取り、その大きさの下ごしらえ（{@link Make}）を返す。 */
export function growth(
  prepare: (n: number) => Make,
  n: number,
  { factor = 2, rounds = 7, batch = 1 }: { factor?: number; rounds?: number; batch?: number } = {},
): Growth {
  const small = prepare(n)
  const large = prepare(n * factor)
  // 1回ずつ空回しする（最初の1回は、読み込みや最適化の分だけ遅い）。
  measure(small, 1)
  measure(large, 1)
  let s = Number.POSITIVE_INFINITY
  let l = Number.POSITIVE_INFINITY
  for (let i = 0; i < rounds; i++) {
    s = Math.min(s, measure(small, batch))
    l = Math.min(l, measure(large, batch))
  }
  return { ratio: l / s, small: s, large: l }
}

/**
 * 同じ大きさで、2つのやり方の手間の比（other ÷ base）。交互に1回ずつ rounds 回測り、それぞれいちばん速い回で比べる
 * （例: 見張りのあるときと無いとき。機械が重くても、両方が同じだけ遅くなる）。
 */
export function relative(base: Make, other: Make, { rounds = 7 }: { rounds?: number } = {}): Growth {
  measure(base, 1)
  measure(other, 1)
  let s = Number.POSITIVE_INFINITY
  let l = Number.POSITIVE_INFINITY
  for (let i = 0; i < rounds; i++) {
    s = Math.min(s, measure(base, 1))
    l = Math.min(l, measure(other, 1))
  }
  return { ratio: l / s, small: s, large: l }
}
