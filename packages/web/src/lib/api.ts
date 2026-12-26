// Thin fetch wrapper — every call sends the session cookie. Throws ApiError on non-2xx
// so route loaders/actions can `throw` into React Router error boundaries.
//
// Glance は、ここで D1 の「印」（bookmark）をサーバーと行き来させていた（複製から読んでも、自分の書き込みが
// 見えるようにするため）。本製品は、読み取りの複製を使わない（SPEC 5.1。サーバーは主だけを読む）ので、
// そのやり取りは外した。

import { memoGuard } from './memo'

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** 答えの本文（JSON なら。上限で断られたときの数などを、画面が読む。TC-4）。 */
    public body?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await memoGuard(path, init?.method, () => fetch(path, { credentials: 'include', ...init }))
  if (!res.ok) {
    let message = res.statusText
    let body: unknown
    try {
      body = await res.json()
      const code = (body as { error?: unknown } | null)?.error
      if (typeof code === 'string' && code !== '') message = code
    } catch {
      // non-JSON error body — keep statusText
    }
    throw new ApiError(res.status, message, body)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

function jsonInit(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) => request<T>(path, jsonInit('POST', body)),
  // Multipart POST (file uploads): never set content-type — the browser adds the multipart
  // boundary itself. The session cookie still rides along via request()'s credentials: 'include'.
  postForm: <T>(path: string, form: FormData) => request<T>(path, { method: 'POST', body: form }),
  put: <T>(path: string, body?: unknown) => request<T>(path, jsonInit('PUT', body)),
  patch: <T>(path: string, body?: unknown) => request<T>(path, jsonInit('PATCH', body)),
  // A body is optional but real: removing a reaction says WHICH emoji, and the resource being
  // deleted has no id of its own to put in the path.
  delete: <T>(path: string, body?: unknown) => request<T>(path, jsonInit('DELETE', body)),
}
