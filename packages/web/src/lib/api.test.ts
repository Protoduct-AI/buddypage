import { describe, expect, test } from 'bun:test'
import { ApiError, api } from './api'

// 画面の API の入口のテスト。
// Glance のこのファイルは、D1 の「印」（bookmark）のやり取りの4本だった。読み取りの複製を使わなくなり
// （SPEC 5.1）、やり取りそのものを外したので、4本は消した。代わりに、入口の基本の動きと、
// 「印を送らない・受け取っても覚えない」を確かめる。

type Call = { url: string; init?: RequestInit }

function stubFetch(respond: (call: Call) => Response = () => Response.json({})) {
  const calls: Call[] = []
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const call = { url, init }
    calls.push(call)
    return Promise.resolve(respond(call))
  }) as unknown as typeof fetch
  return calls
}

const headersOf = (call: Call) => new Headers(call.init?.headers)

describe('api — the thin fetch wrapper', () => {
  test('every call sends the session cookie (credentials: include)', async () => {
    const calls = stubFetch()
    await api.get('/api/a')
    await api.post('/api/a', { x: 1 })
    await api.delete('/api/a')
    for (const call of calls) expect(call.init?.credentials).toBe('include')
  })

  test('a JSON body is serialised with its content type; a call without a body sends neither', async () => {
    const calls = stubFetch()
    await api.patch('/api/a', { title: 't' })
    expect(calls[0].init?.method).toBe('PATCH')
    expect(calls[0].init?.body).toBe('{"title":"t"}')
    expect(headersOf(calls[0]).get('content-type')).toBe('application/json')
    await api.post('/api/a')
    expect(calls[1].init?.body).toBeUndefined()
    expect(headersOf(calls[1]).get('content-type')).toBeNull()
  })

  test('a form body leaves the content type to the browser (multipart boundary)', async () => {
    const calls = stubFetch()
    const form = new FormData()
    form.set('file', new Blob(['x']), 'x.txt')
    await api.postForm('/api/upload', form)
    expect(calls[0].init?.body).toBe(form)
    expect(headersOf(calls[0]).get('content-type')).toBeNull()
  })

  test('a 2xx JSON answer is returned; 204 answers undefined', async () => {
    stubFetch(() => Response.json({ id: 'a1' }))
    expect(await api.get<{ id: string }>('/api/a')).toEqual({ id: 'a1' })
    stubFetch(() => new Response(null, { status: 204 }))
    expect(await api.delete('/api/a')).toBeUndefined()
  })

  test('a non-2xx answer throws ApiError with the status and the server’s error code', async () => {
    stubFetch(() => Response.json({ error: 'login_unavailable', message: 'm', fix: 'f' }, { status: 503 }))
    const err = await api.get('/api/a').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect([err.status, err.message]).toEqual([503, 'login_unavailable'])
  })

  test('a non-JSON error body falls back to the status text', async () => {
    stubFetch(() => new Response('<html>bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }))
    const err = await api.get('/api/a').catch((e) => e)
    expect([err.status, err.message]).toEqual([502, 'Bad Gateway'])
  })

  // 印（bookmark）のやり取りは、もう無い。サーバーが印を返してきても、次の要求に付けない。
  test('no D1 bookmark is ever sent, even after a response carries one', async () => {
    const calls = stubFetch(() =>
      Response.json({}, { headers: { 'x-app-d1-bookmark': 'bm-1', 'x-d1-bookmark': 'bm-2' } }),
    )
    await api.get('/api/a')
    await api.post('/api/a', { x: 1 })
    await api.get('/api/b')
    for (const call of calls) {
      const names = [...headersOf(call).keys()]
      expect(names.filter((name) => name.includes('bookmark'))).toEqual([])
    }
  })
})
