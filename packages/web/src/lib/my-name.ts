// 自分の表示名（TV-2。12/9 本番の通し試験のつまずき: メールの確認コードで登録した人は名前が空で、招待のメールが
// 「ほかの利用者が…」になる）。サーバーは `GET /api/me` の `user.name` と `user.nameEditable`、`PUT /api/me/name`。
//
// - 名前を決められるのは、ログイン（提供元）に名前が無い人だけ（`nameEditable`）。ログインに名前があれば、そちらが正。
// - 画面の中では、この1つの置き場を、設定の「表示名」と、招待の所の一言（名前を入れる誘い）が読む。
//   片方で保存すると、もう片方もすぐ変わる（誘いが消える）。
// - `/api/me` は、だれかが初めて使うときに1回だけ読む。読めなければ「決められない」（何も出さない）。
import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api'
import { onOwnerChange } from './memo'

export interface MyName {
  /** 読み終えたか。 */
  loaded: boolean
  /** 自分の ID（読めなければ null）。このブラウザーに覚えることを、人ごとに分ける。 */
  userId: string | null
  name: string | null
  /** ここで名前を決められるか（ログインに名前が無い人）。 */
  editable: boolean
}

const INITIAL: MyName = { loaded: false, userId: null, name: null, editable: false }
let current: MyName = INITIAL
let loading: Promise<MyName> | null = null
let asked = 0
const listeners = new Set<() => void>()

function set(next: MyName) {
  current = next
  for (const fn of listeners) fn()
}

// 人が替わったら、前の人の名前を捨てて読み直す（前の人の名前を、次の人の名前として保存させない）。
onOwnerChange(() => {
  const used = loading !== null
  loading = null
  asked++
  set(INITIAL)
  if (used) void loadMyName()
})

/** `/api/me` から読む（1回だけ。読めなければ、決められない扱い）。 */
export function loadMyName(): Promise<MyName> {
  if (!loading) {
    const mine = ++asked
    loading = api.get<{ user?: { id?: unknown; name?: unknown; nameEditable?: unknown } }>('/api/me').then(
      (me) => {
        const name = typeof me.user?.name === 'string' && me.user.name !== '' ? me.user.name : null
        const userId = typeof me.user?.id === 'string' && me.user.id !== '' ? me.user.id : null
        // 保存が先に終わっていれば、そちらを残す。人が替わる前に頼んだ答えは使わない。
        if (mine === asked && !current.loaded)
          set({ loaded: true, userId, name, editable: me.user?.nameEditable === true })
        return current
      },
      () => {
        if (mine === asked && !current.loaded) set({ loaded: true, userId: null, name: null, editable: false })
        return current
      },
    )
  }
  return loading
}

/** 今の表示名（変わると描き直す）。初めて使うときに読む。 */
export function useMyName(): MyName {
  useEffect(() => {
    void loadMyName()
  }, [])
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => current,
    () => INITIAL,
  )
}

/** 名前を保存する。サーバーが整えた名前を置き場に入れて返す。断られたら `ApiError`（`invalid_name` など）。 */
export async function saveMyName(name: string): Promise<string> {
  const who = current.userId
  const res = await api.put<{ name: string }>('/api/me/name', { name })
  // 待つ間に人が替わっていたら、置き場に入れない（次の人の名前に見せない）。
  if (who !== null && current.userId !== who) return res.name
  set({ ...current, loaded: true, name: res.name, editable: true })
  return res.name
}

/** テストだけで使う: 置き場を空に戻す。 */
export function resetMyNameForTest(): void {
  current = INITIAL
  loading = null
  listeners.clear()
}
