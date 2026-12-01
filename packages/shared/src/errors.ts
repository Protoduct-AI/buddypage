// API のエラーの形（SPEC 6.1）。本文は `{ error, message, fix }`。
// サーバー（packages/api）と画面（packages/web）が同じ定義を使う。

/** エラーの状態コードと、その意味。 */
export const API_STATUS = {
  /** 未ログイン。 */
  unauthorized: 401,
  /** 権限なし（理由つき）。 */
  forbidden: 403,
  /** 無い、または見せられない。 */
  notFound: 404,
  /** 番号がぶつかった、ブロックが消えた。 */
  conflict: 409,
  /** 大きすぎ。 */
  tooLarge: 413,
  /** 当てはまらない（指した ID が無い、同じ ID が2つある）。 */
  unprocessable: 422,
  /** 回数の上限。 */
  tooMany: 429,
  /** 確かめられない、保存できない。断る側に倒す。 */
  unavailable: 503,
} as const
export type ApiStatus = (typeof API_STATUS)[keyof typeof API_STATUS]

/** エラーの本文。`error` は機械が読む短い印、`message` は人が読む文、`fix` は次にすること。 */
export interface ApiErrorBody {
  error: string
  message: string
  fix?: string
}

export function apiError(error: string, message: string, fix?: string): ApiErrorBody {
  return fix === undefined ? { error, message } : { error, message, fix }
}

/** 受け取った値がエラーの本文の形かどうか。 */
export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.error === 'string' && typeof v.message === 'string' && (v.fix === undefined || typeof v.fix === 'string')
  )
}
