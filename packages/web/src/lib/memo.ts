// 一度読んだ答えの控え（一覧の並びと、左のメニューの中身）。画面を移って戻ったとき、控えをすぐ出し、裏で必ず読み直す。
//
// - 置き場はこの頁のメモリだけ（端末には書かない）。頁を読み直す・閉じると消える。
// - 古いもの・見えてはいけないものを残さない: 何かを書き換えたら全部捨てる（消したもの・外した共有が、控えから出ない）。
//   401（ログインが切れた）、ログアウト、人が替わったときも全部捨てる。5分より古い控えは使わない。
// - 書き換えの前に出した読み込みの答えは、控えに入れない（番号 `memoTicket` で比べる）。
// - 鍵には組織を入れる（組織を切り替えた直後に、前の組織のものを出さない）。
import { useSyncExternalStore } from 'react'

export const MEMO_MAX_AGE_MS = 5 * 60_000
const MAX_ENTRIES = 40

let generation = 0
const store = new Map<string, { value: unknown; at: number }>()

export function memoRead<T>(key: string, now = Date.now()): T | null {
  const hit = store.get(key)
  if (!hit) return null
  if (now - hit.at > MEMO_MAX_AGE_MS) {
    store.delete(key)
    return null
  }
  return hit.value as T
}

/** 読み込みを出すときに取る番号。答えを入れるときに渡す。 */
export const memoTicket = (): number => generation

export function memoWrite(key: string, value: unknown, ticket: number, now = Date.now()): void {
  if (ticket !== generation) return
  store.delete(key)
  store.set(key, { value, at: now })
  const oldest = store.keys().next().value
  if (store.size > MAX_ENTRIES && oldest !== undefined) store.delete(oldest)
}

export function memoDrop(key: string): void {
  store.delete(key)
}

export function memoClear(): void {
  generation++
  store.clear()
}

// 控えの持ち主（この頁で最後に分かった利用者）。控えを捨てても、時間がたっても忘れない（忘れると、人が替わったことに
// 気づけない）。undefined は、まだ分からない。
let owner: string | null | undefined
let ownerEpoch = 0
const ownerListeners = new Set<() => void>()

/** `/api/me` を読むたびに渡す。前と違う人なら、控えを捨てて、出ている画面（左のメニューと中の画面）も作り直させる。 */
export function memoOwner(id: string | null): void {
  if (owner === id) return
  const known = owner !== undefined
  owner = id
  memoClear()
  if (!known) return
  ownerEpoch++
  for (const fn of ownerListeners) fn()
}

/** 人が替わったときに呼ぶ（初めて分かったときは呼ばない）。 */
export function onOwnerChange(fn: () => void): () => void {
  ownerListeners.add(fn)
  return () => ownerListeners.delete(fn)
}

/** 人が替わるたびに変わる番号。外枠の key に使う。 */
export const useOwnerEpoch = (): number =>
  useSyncExternalStore(
    onOwnerChange,
    () => ownerEpoch,
    () => 0,
  )

/** テストだけ: 読む前に戻す。 */
export function resetMemo(): void {
  owner = undefined
  memoClear()
}

/** 一覧とメニューの中身に関わらない書き換え（お知らせの設定、画面の設定）。捨てない。 */
const UNRELATED = /^\/api\/(notifications|me\/preferences)(\/|\?|$)/

/** API を呼ぶ所が使う: 書き換えの前と後、401 のときに捨てる。 */
export async function memoGuard(
  path: string,
  method: string | undefined,
  run: () => Promise<Response>,
): Promise<Response> {
  const writes = method !== undefined && method !== 'GET' && method !== 'HEAD' && !UNRELATED.test(path)
  if (writes) memoClear()
  try {
    const res = await run()
    if (res.status === 401) memoClear()
    return res
  } finally {
    if (writes) memoClear()
  }
}
