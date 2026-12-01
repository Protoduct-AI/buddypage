// `get_events` の待つ読み方（TC-6a。SPEC v08 2b 章 A2 (a)）。
//
// 決め（報告 2026-11-27_TC-6a_get_eventsの待つ読み方.md）:
// - 待つのは Worker の要求の中だけ。Durable Object には待たせない（DO は待つ間も時間で数えられる。Worker は CPU の
//   時間で数えられ、D1 の答えやタイマーを待つ間は数えない）。
// - 新しい出来事は、D1 の出来事の表を `EVENTS_WAIT_POLL_MS` ごとに読み直して知る（部屋からの知らせは使わない。出来事は
//   部屋のほかに、共有・版・コメントの経路からも D1 に入るので、知らせの口を全部に足すより確か）。
// - **読み直すたびに、最初の読みと同じ1つの問い合わせで、権限を確かめ直す**（文書を指す読み方は `collectFacts` と
//   `decideArtifact`、全部の読み方は `visibleArtifacts`）。待つ間に共有や鍵が外れたら、次の読み直しから中身は出ない。
// - 待つ数: 人ごとの回数の制限（`RL_MCP_WAIT`。実際に待ちに入る呼び出しだけを数える）と、同じ isolate の中で、
//   同じ鍵・許可の待ちは `EVENTS_WAITS_PER_CREDENTIAL` まで（越えたら、いちばん古い待ちを、空のまま先に返す）。

/** 待てる長さの上限（秒。SPEC の「最大 25 秒（仮）」）。 */
export const EVENTS_WAIT_MAX_SECONDS = 25

/** 待つ間に、出来事の表を読み直す間隔（ミリ秒）。 */
export const EVENTS_WAIT_POLL_MS = 1000

/** 同じ isolate の中で、同じ鍵・許可が同時に持てる待ち。 */
export const EVENTS_WAITS_PER_CREDENTIAL = 2

export type WaitEnd = 'events' | 'timeout' | 'replaced'

export interface WaitClock {
  now(): number
  sleep(ms: number): Promise<void>
}

export const realClock: WaitClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

interface Waiter {
  release(): void
}

/** isolate の中の、鍵・許可ごとの待ち（古い順）。 */
const waiters = new Map<string, Waiter[]>()

/** テスト用: 今の待ちの数（isolate の中の全部）。 */
export const waitingCount = (): number => [...waiters.values()].reduce((sum, list) => sum + list.length, 0)

function enter(credential: string, waiter: Waiter) {
  const list = waiters.get(credential) ?? []
  list.push(waiter)
  waiters.set(credential, list)
  // 多すぎる分は、古いほうから先に返す（新しい呼び出しが、いちばん新しい続きを持っている）。
  while (list.length > EVENTS_WAITS_PER_CREDENTIAL) list.shift()?.release()
}

function leave(credential: string, waiter: Waiter) {
  const list = waiters.get(credential)
  if (!list) return
  const i = list.indexOf(waiter)
  if (i >= 0) list.splice(i, 1)
  if (list.length === 0) waiters.delete(credential)
}

/**
 * `read` を、`done` が真になるか、期限（今から `ms`）まで、`pollMs` ごとに呼び直す。最後に読んだ値を返す。
 * 最初の読みは呼ぶ側が済ませている（`first`）。
 */
export async function waitForNews<T>(
  first: T,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  options: { ms: number; pollMs: number; credential: string; clock: WaitClock },
): Promise<{ value: T; waitedMs: number; ended: WaitEnd }> {
  const { clock, credential } = options
  const start = clock.now()
  const deadline = start + options.ms
  let released = false
  let wake: () => void = () => undefined
  const waiter: Waiter = {
    release() {
      released = true
      wake()
    },
  }
  enter(credential, waiter)
  try {
    let value = first
    for (;;) {
      if (released) return { value, waitedMs: clock.now() - start, ended: 'replaced' }
      const left = deadline - clock.now()
      if (left <= 0) return { value, waitedMs: clock.now() - start, ended: 'timeout' }
      await Promise.race([
        clock.sleep(Math.min(options.pollMs, left)),
        new Promise<void>((resolve) => {
          wake = resolve
        }),
      ])
      if (released) return { value, waitedMs: clock.now() - start, ended: 'replaced' }
      value = await read()
      if (done(value)) return { value, waitedMs: clock.now() - start, ended: 'events' }
    }
  } finally {
    leave(credential, waiter)
  }
}
