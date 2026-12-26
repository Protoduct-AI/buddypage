// 部屋の、利用者ごとの更新の回数の上限（TY-2。SPEC_room_writes_v02 9.1）。
//
// - 数えるのは、部屋が実際に保存した人の更新の通（当てても変わらない更新・断った更新・エージェントと部屋の書き込みは数えない）。
// - 利用者ごと（接続をまたぐ。同じ人の複数のタブは合わせて数える。つなぎ直しても 0 に戻らない）。
// - 部屋のメモリーの中だけ（保存しない。部屋が起き直したら 0 から）。
// - 「直近 `windowMs` の通の数」で見る（すべる窓）。段（上限の数）は、送った接続ごとに呼ぶ側が選ぶ。

/** 上限の既定（SPEC 9.1）。まとめる画面（部屋の W が 0 より大きく、名乗った接続）は 10 秒に 60 通、そのほかは 300 通。 */
export const WRITE_RATE = { windowMs: 10_000, batched: 60, single: 300 } as const

/** 覚えておく利用者の数の上限（越えたら、窓の外になった人から捨てる。部屋に入れる人の数より十分大きい）。 */
const MAX_USERS = 2_000

export class WriteRate {
  /** 利用者ごとの、保存した通の時刻（古い順）。長さは、使った上限のうち大きい方を越えない。 */
  readonly #log = new Map<string, number[]>()

  /** 窓の外の時刻を捨てた、その人の記録。 */
  #recent(user: string, windowMs: number, now: number): number[] {
    const log = this.#log.get(user)
    if (!log) return []
    let drop = 0
    while (drop < log.length && (log[drop] as number) <= now - windowMs) drop++
    if (drop > 0) log.splice(0, drop)
    if (log.length === 0) this.#log.delete(user)
    return log
  }

  /**
   * 今もう1通を保存してよいか。よければ 0。越えるなら、次に1通を保存してよくなるまでのミリ秒（1 以上）。記録はしない
   * （保存した後に `record` を呼ぶ）。
   */
  waitFor(user: string, limit: number, windowMs: number, now: number): number {
    const log = this.#recent(user, windowMs, now)
    if (log.length < limit) return 0
    // 窓の中の通が limit - 1 まで減る時刻（古い方から log.length - limit + 1 個が窓を出る時）。
    const leaving = log[log.length - limit] as number
    return Math.max(1, leaving + windowMs - now)
  }

  /** 保存した1通を記録する。`keep` は、覚えておく長さ（使う上限のうち大きい方）。 */
  record(user: string, now: number, keep: number): void {
    let log = this.#log.get(user)
    if (!log) {
      if (this.#log.size >= MAX_USERS) this.#forgetOldest()
      log = []
      this.#log.set(user, log)
    }
    log.push(now)
    if (log.length > keep) log.splice(0, log.length - keep)
  }

  /** 最後の通がいちばん古い人を1人忘れる（メモリーの上限）。 */
  #forgetOldest(): void {
    let oldest: string | null = null
    let at = Number.POSITIVE_INFINITY
    for (const [user, log] of this.#log) {
      const last = log.at(-1) ?? Number.NEGATIVE_INFINITY
      if (last < at) {
        at = last
        oldest = user
      }
    }
    if (oldest !== null) this.#log.delete(oldest)
  }

  /** 覚えている人の数（テスト用）。 */
  get users(): number {
    return this.#log.size
  }
}
