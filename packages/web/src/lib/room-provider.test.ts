// T1-4b: 画面の入口での復旧（試作A の追記の中くらいの3）。一時の障害と、恒久の失効と、ログイン切れを分ける。
// 接続券の発行だけを偽物にする（WebSocket は開かない）。部屋との実際のやり取りは e2e/room-tabs.spec.ts。
import { afterEach, expect, test } from 'bun:test'
import { createRoomProvider, withoutUnloadListener } from './room-provider'

const realFetch = globalThis.fetch
let providers: ReturnType<typeof createRoomProvider>[] = []

afterEach(() => {
  globalThis.fetch = realFetch
  for (const p of providers) p.destroy()
  providers = []
})

function ticketEndpoint(statuses: number[]) {
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input))
    const status = statuses.length > 1 ? (statuses.shift() as number) : statuses[0]
    return new Response('{}', { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return calls
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await wait(10)
  }
}

function open() {
  const provider = createRoomProvider({ artifactId: 'doc-1' })
  providers.push(provider)
  provider.doc.getText('body').insert(0, 'unsaved')
  return provider
}

test('a lapsed sign-in (401) stops without discarding unsaved text, and reconnect() asks again', async () => {
  const calls = ticketEndpoint([401])
  const provider = open()
  await until(() => provider.state.status === 'signed-out')
  const doc = provider.doc
  await wait(400)
  expect(calls).toHaveLength(1)
  expect(provider.doc).toBe(doc)
  expect(provider.doc.getText('body').toString()).toBe('unsaved')
  ticketEndpoint([404])
  provider.reconnect()
  await until(() => provider.state.status === 'forbidden')
  expect(provider.doc.getText('body').toString()).toBe('unsaved')
})

test('temporary failures (503, 429) keep retrying with the same document; a permanent 403 or 404 stops', async () => {
  for (const permanent of [403, 404]) {
    const calls = ticketEndpoint([503, 429, permanent])
    const provider = open()
    const doc = provider.doc
    await until(() => provider.state.status === 'retrying')
    await until(() => provider.state.status === 'forbidden')
    expect(calls).toHaveLength(3)
    expect(provider.doc).toBe(doc)
    expect(provider.doc.getText('body').toString()).toBe('unsaved')
    await wait(400)
    expect(calls).toHaveLength(3)
  }
})

test('the provider never registers an unload listener (blocked by Permissions-Policy); pagehide takes my cursor back', async () => {
  let tickets = 0
  globalThis.fetch = (async () => {
    tickets++
    return Response.json({ ticket: `t-${tickets}`, role: 'editor', rulesVersion: 1 })
  }) as unknown as typeof fetch
  const added: string[] = []
  const realAdd = window.addEventListener
  window.addEventListener = function (this: Window, type: string, ...rest: unknown[]) {
    added.push(type)
    return (realAdd as (...args: unknown[]) => void).call(this, type, ...rest)
  } as typeof window.addEventListener
  try {
    const provider = createRoomProvider({ artifactId: 'doc-1' })
    providers.push(provider)
    // 2枚目の券を頼んだ ＝ 1つ目の provider を作り、つなごうとして切れた（手元に部屋は無い）。
    await until(() => tickets >= 2)
    expect(added).not.toContain('unload')
    expect(added).toContain('pagehide')
    provider.awareness.setLocalStateField('text', { anchor: {}, head: {} })
    window.dispatchEvent(new Event('pagehide'))
    expect(provider.awareness.getLocalState()).toBeNull()
  } finally {
    window.addEventListener = realAdd
  }
})

test('withoutUnloadListener drops only unload, only while making, and puts addEventListener back even when making fails', () => {
  const original = window.addEventListener
  const seen: string[] = []
  const spy = function (this: Window, type: string) {
    seen.push(type)
  } as unknown as typeof window.addEventListener
  window.addEventListener = spy
  try {
    const made = withoutUnloadListener(() => {
      window.addEventListener('unload', () => {})
      window.addEventListener('pagehide', () => {})
      window.addEventListener('beforeunload', () => {})
      return 'made'
    })
    expect(made).toBe('made')
    expect(seen).toEqual(['pagehide', 'beforeunload'])
    expect(window.addEventListener).toBe(spy)
    // 作り終わった後は、unload もそのまま通る（ずっと止めるのではない）。
    window.addEventListener('unload', () => {})
    expect(seen.at(-1)).toBe('unload')
    // 作るのに失敗しても、元に戻る。
    expect(() =>
      withoutUnloadListener(() => {
        throw new Error('construct failed')
      }),
    ).toThrow('construct failed')
    expect(window.addEventListener).toBe(spy)
  } finally {
    window.addEventListener = original
  }
})

test('coming back from the back/forward cache (pageshow, persisted) shows my cursor again; a normal pageshow does not', async () => {
  globalThis.fetch = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
  const provider = createRoomProvider({ artifactId: 'doc-1' })
  providers.push(provider)
  await until(() => provider.state.status === 'signed-out')
  provider.awareness.setLocalState({ text: { anchor: { a: 1 }, head: { a: 1 } } })
  window.dispatchEvent(new Event('pagehide'))
  expect(provider.awareness.getLocalState()).toBeNull()
  const show = (persisted: boolean) => {
    const event = new Event('pageshow') as Event & { persisted: boolean }
    Object.defineProperty(event, 'persisted', { value: persisted })
    window.dispatchEvent(event)
  }
  show(false)
  expect(provider.awareness.getLocalState()).toBeNull()
  show(true)
  expect(provider.awareness.getLocalState()).toEqual({ text: { anchor: { a: 1 }, head: { a: 1 } } })
})
