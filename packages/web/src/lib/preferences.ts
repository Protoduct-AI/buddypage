// その人だけの画面の設定（サーバーの users.preferences。GET /api/me の `preferences`、PATCH /api/me/preferences）。
// 段2a 波2の小さな直し: 道具の帯の「名前を出す」（`toolbarLabels`。既定は絵だけ。SPEC v05 5章）。
//
// - 画面の中では、この1つの置き場を全部の画面が読む（設定の画面で変えると、開いている文書の帯もすぐ変わる）。
// - 値は `/api/me` を読んだ所（外枠の上の帯・左のメニュー・設定の画面）が `seedPreferences` で入れる。
//   読めるまでは既定（絵だけ）。サーバーが知らない値を返しても、知っている項目だけを読む。
// - 保存は `savePreferences`。成功してから置き場を変える（失敗したら変えない）。
import { useSyncExternalStore } from 'react'
import { api } from './api'

export interface Preferences {
  /** 道具の帯のボタンに、名前の文字も出す。 */
  toolbarLabels: boolean
}

export const DEFAULT_PREFERENCES: Preferences = { toolbarLabels: false }

let current: Preferences = DEFAULT_PREFERENCES
const listeners = new Set<() => void>()
/**
 * 保存した回数。`/api/me` を頼んだ後に保存があれば、その答えは保存より古いかもしれないので入れない
 * （設定の画面と左のメニューが別々に読み、遅れた答えが保存したばかりの値を戻すのを防ぐ。波2のレビューの気づき1）。
 */
let saves = 0

/** `/api/me` を頼む直前に取る印。答えを `seedPreferences(raw, ticket)` に渡す。 */
export function preferencesTicket(): number {
  return saves
}

/** サーバーの答えを、知っている項目だけの設定に読む。形が違えば既定。 */
export function readPreferences(raw: unknown): Preferences {
  const value = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return { toolbarLabels: value.toolbarLabels === true }
}

function set(next: Preferences) {
  if (next.toolbarLabels === current.toolbarLabels) return
  current = next
  for (const fn of listeners) fn()
}

/**
 * `/api/me` の答えの `preferences` を入れる（無ければ何もしない: 古いサーバーの答えで、選んだ値を消さない）。
 * `ticket` は頼む直前の `preferencesTicket()`。その後に保存があった答えは捨てる。
 */
export function seedPreferences(raw: unknown, ticket: number): void {
  if (raw === undefined || ticket !== saves) return
  set(readPreferences(raw))
}

/** 今の設定（変わると描き直す）。 */
export function usePreferences(): Preferences {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => current,
    () => DEFAULT_PREFERENCES,
  )
}

/** 自分の設定を読む（`/api/me`）。読めた値を置き場にも入れる。 */
export async function loadPreferences(): Promise<Preferences> {
  const ticket = preferencesTicket()
  const me = await api.get<{ preferences?: unknown }>('/api/me')
  seedPreferences(me.preferences, ticket)
  return current
}

/** 変える。サーバーが受けた値を置き場に入れて返す。 */
export async function savePreferences(patch: Partial<Preferences>): Promise<Preferences> {
  saves += 1
  const res = await api.patch<{ preferences: unknown }>('/api/me/preferences', patch)
  saves += 1
  set(readPreferences(res.preferences))
  return current
}

/** テストだけ: 既定に戻す。 */
export function resetPreferences(): void {
  saves += 1
  set(DEFAULT_PREFERENCES)
}
