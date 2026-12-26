// TG-5: HTML のスライドの画像を、枠へ渡すバイトにする（images.ts）。
import { afterEach, describe, expect, test } from 'bun:test'
import { clearSlideImagesForTest, loadSlideImages, setSlideImageClockForTest, slideImageCacheForTest } from './images'

const A = '0123456789abcdef0123456789abcdef'
const B = 'fedcba9876543210fedcba9876543210'
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const original = globalThis.fetch

afterEach(() => {
  globalThis.fetch = original
  clearSlideImagesForTest()
})

function serve(map: Record<string, { type: string; bytes: number } | 'fail'>) {
  const calls: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    const hit = map[url]
    if (!hit || hit === 'fail') return new Response('no', { status: 404 })
    return new Response(new Uint8Array(hit.bytes), { headers: { 'content-type': hit.type } })
  }) as typeof fetch
  return calls
}

const route = (id: string) => `/api/artifacts/l1/attachments/${id}`

describe('loadSlideImages', () => {
  test('reads only the attachments the source and the CSS point to; skips unknown types and failures; remembers what it read', async () => {
    let t = 1_000
    setSlideImageClockForTest(() => t)
    const calls = serve({
      [route(A)]: { type: 'image/png', bytes: 10 },
      [route(B)]: { type: 'text/html', bytes: 10 },
      [route(C)]: 'fail',
    })
    const html = `<img src="attachment:${A}"><img src="attachment:${B}"><img src="attachment:${C}"><img src="https://x.example/a.png">`
    const css = `.a { background: url(attachment:${A}) }`
    const first = await loadSlideImages(html, css, route)
    expect(first.map((i) => [i.id, i.type, i.bytes.byteLength])).toEqual([[A, 'image/png', 10]])
    expect(calls.some((u) => u.includes('x.example'))).toBe(false)
    const again = await loadSlideImages(html, css, route)
    expect(again).toHaveLength(1)
    // A は覚えた。読めなかった C と、種類の違う B は、30 秒は読み直さない（打つたびに待たない）。
    expect(calls.filter((u) => u === route(A))).toHaveLength(1)
    expect(calls.filter((u) => u === route(B))).toHaveLength(1)
    expect(calls.filter((u) => u === route(C))).toHaveLength(1)
    t += 30_000
    expect(await loadSlideImages(html, css, route)).toHaveLength(1)
    expect(calls.filter((u) => u === route(A))).toHaveLength(1)
    expect(calls.filter((u) => u === route(C))).toHaveLength(2)
  })

  test('without a route (no access), nothing is read', async () => {
    const calls = serve({})
    expect(await loadSlideImages(`<img src="attachment:${A}">`, '', () => null)).toEqual([])
    expect(calls).toEqual([])
  })
  test('what it remembers stays under 64 MiB in total (oldest first out)', async () => {
    const MiB = 1024 * 1024
    const ids = Array.from({ length: 6 }, (_, i) => String(i).repeat(32))
    serve(Object.fromEntries(ids.map((id) => [route(id), { type: 'image/png', bytes: 15 * MiB }])))
    for (const id of ids) {
      expect(await loadSlideImages(`<img src="attachment:${id}">`, '', route)).toHaveLength(1)
    }
    const { count, bytes } = slideImageCacheForTest()
    expect(bytes).toBeLessThanOrEqual(64 * MiB)
    expect(count).toBe(4)
  })

  test('a read that hangs is given up (time limit), so the slide is not left loading', async () => {
    let signal: AbortSignal | undefined
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal?.reason))
      })
    }) as typeof fetch
    const pending = loadSlideImages(`<img src="attachment:${A}">`, '', route)
    expect(signal).toBeInstanceOf(AbortSignal)
    // 時間切れと同じ形で止める（実際は 8 秒）。
    ;(signal as AbortSignal & { dispatchEvent(e: Event): boolean }).dispatchEvent(new Event('abort'))
    expect(await pending).toEqual([])
    // 止まった道は、すぐには読み直さない。
    let again = 0
    globalThis.fetch = (async () => {
      again++
      return new Response('no', { status: 404 })
    }) as typeof fetch
    expect(await loadSlideImages(`<img src="attachment:${A}">`, '', route)).toEqual([])
    expect(again).toBe(0)
  })
})
