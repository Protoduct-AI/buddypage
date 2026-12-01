// T2a-4 のテストの土台: 本体の `env.ROOM`（Durable Object の束ね）の代わりに、名前ごとに本物の部屋（room.ts。偽の実行環境
// room/testing.ts の上）を立てる束ね。MCP の道具と HTTP の経路は、本物の `readRoom` と部屋の書く口を通る。
// **テストだけが読み込む。本体からは読み込まない。**

import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { RoomTuning } from '../room/room'
import { type RoomHarness, type loadRoomClass, makeRoomHarness } from '../room/testing'

type RoomClass = Awaited<ReturnType<typeof loadRoomClass>>

export interface RoomNamespace {
  /** `env.ROOM` に入れる束ね。 */
  binding: DurableObjectNamespace
  /** 名前（＝ 文書の ID）の部屋。無ければ作る。 */
  harness(name: string): RoomHarness
  /** もう作った部屋だけ。 */
  existing(name: string): RoomHarness | undefined
  /** 部屋に届いた要求の道（順に）。 */
  readonly calls: { name: string; path: string }[]
  /**
   * 部屋の数字（全部の部屋が、呼ぶたびに読む。テストの途中で変えてよい。例: 行き先の形を 1 → 2 に切り替える）。
   */
  readonly tuning: Partial<RoomTuning>
  /**
   * 道（例 `/internal/edit`）ごとに、部屋が答えた後で、その答えを捨てる回数（保存の後・答えの前に落ちた、のまね）。
   * 呼ぶ側には、届かなかった（例外）に見える。
   */
  readonly loseAnswers: Record<string, number>
}

export function makeRoomNamespace(
  Room: RoomClass,
  db: DrizzleD1Database,
  tuning: Partial<RoomTuning> = {},
): RoomNamespace {
  const rooms = new Map<string, RoomHarness>()
  const calls: { name: string; path: string }[] = []
  const loseAnswers: Record<string, number> = {}
  const harness = (name: string): RoomHarness => {
    let h = rooms.get(name)
    if (!h) {
      h = makeRoomHarness(Room, { artifactId: name, db, tuning })
      rooms.set(name, h)
    }
    return h
  }
  const binding = {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      async fetch(request: Request) {
        calls.push({ name, path: new URL(request.url).pathname })
        const h = harness(name)
        const path = new URL(request.url).pathname
        const res = await h.room.fetch(request)
        await h.settle()
        if ((loseAnswers[path] ?? 0) > 0) {
          loseAnswers[path] = (loseAnswers[path] ?? 0) - 1
          throw new Error('test: the answer of the room was lost')
        }
        return res
      },
    }),
  } as unknown as DurableObjectNamespace
  return { binding, harness, existing: (name) => rooms.get(name), calls, tuning, loseAnswers }
}

/**
 * 部屋が次に権限を聞く所で、1回だけ止める（TX-1b）。`before` は D1 を読む前、`after` は読んだ後・部屋が答えを受け取る前。
 * `skip` 回はそのまま通し、その次で止める。`reached` は部屋がそこに着いたら解ける（時間では待たない）。`release` で進める。
 */
export function holdNextAccess(h: RoomHarness, where: 'before' | 'after' = 'before', skip = 0) {
  let left = skip
  let arrive: () => void = () => undefined
  const reached = new Promise<void>((resolve) => {
    arrive = resolve
  })
  let open: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  h.control.accessWait = async (stage) => {
    if (stage !== where) return
    if (left-- > 0) return
    h.control.accessWait = null
    arrive()
    await gate
  }
  return { reached, release: () => open() }
}
