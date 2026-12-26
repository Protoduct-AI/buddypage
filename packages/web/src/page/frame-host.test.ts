// TP-4: ページの枠（frame-host.ts）の守り。枠の中身（本物の runner）は e2e/page-screen.spec.ts。
// ここでは、枠の窓から来たふりの知らせを本体の窓に送り、受ける・捨てるの決まりを確かめる。
import { afterEach, describe, expect, test } from 'bun:test'
import { NONCE_PATTERN } from '@app/content/protocol'
import { type PageFrame, type PageFrameFailure, mountPageFrame } from './frame-host'

const ORIGIN = 'http://127.0.0.1:9'

interface Harness {
  frame: PageFrame
  nonce: string
  win: Window
  posted: unknown[]
  rendered: number
  heights: number[]
  errors: string[]
  links: string[]
  failed: PageFrameFailure[]
  /** 枠の窓から来たふりの知らせ。 */
  send(data: unknown, opts?: { origin?: string; source?: unknown }): void
}

const mounted: PageFrame[] = []
afterEach(() => {
  for (const f of mounted.splice(0)) f.dispose()
  document.body.innerHTML = ''
})

function mount(source = '<p>hi</p>', timeoutMs = 10_000): Harness {
  // happy-dom は枠の URL を本当に読みに行くので、枠は文書につながず、偽の窓（本体が送った知らせを拾う）を持たせる。
  const h = { posted: [], rendered: 0, heights: [], errors: [], links: [], failed: [] } as unknown as Harness
  const win = { postMessage: (data: unknown) => h.posted.push(data) } as unknown as Window
  const parent = document.createElement('div')
  const attached: HTMLIFrameElement[] = []
  parent.append = ((el: HTMLIFrameElement) => {
    Object.defineProperty(el, 'contentWindow', { value: win, configurable: true })
    attached.push(el)
  }) as typeof parent.append
  const frame = mountPageFrame({
    contentOrigin: ORIGIN,
    format: 'html',
    source,
    parent,
    title: 'ページの中身',
    timeoutMs,
    events: {
      onRendered: () => h.rendered++,
      onHeight: (n) => h.heights.push(n),
      onError: (m) => h.errors.push(m),
      onLink: (u) => h.links.push(u),
      onFailed: (r) => h.failed.push(r),
    },
  })
  mounted.push(frame)
  expect(attached).toEqual([frame.element])
  h.frame = frame
  h.win = win
  h.nonce = new URL(frame.element.src).hash.slice(1)
  h.send = (data, opts = {}) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        data,
        origin: opts.origin ?? 'null',
        source: (opts.source ?? win) as MessageEventSource,
      }),
    )
  return h
}

describe('枠の属性', () => {
  test('sandbox は allow-scripts だけ、allow は空、referrer なし、runner の URL と枠ごとの印', () => {
    const h = mount()
    const el = h.frame.element
    expect(el.getAttribute('sandbox')).toBe('allow-scripts')
    expect(el.getAttribute('allow')).toBe('')
    expect(el.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(el.src.startsWith(`${ORIGIN}/runner.html#`)).toBe(true)
    expect(NONCE_PATTERN.test(h.nonce)).toBe(true)
    // 枠ごとに印が違う。
    expect(mount().nonce).not.toBe(h.nonce)
  })
})

describe('1回だけ渡す', () => {
  test('ready の後に1回だけ render を送る。渡した後の ready は「移動した」として捨てる', () => {
    const h = mount('<b>x</b>')
    h.send({ type: 'ready', nonce: h.nonce })
    expect(h.posted).toEqual([{ type: 'render', nonce: h.nonce, format: 'html', source: '<b>x</b>' }])
    h.send({ type: 'rendered', nonce: h.nonce, height: 10 })
    expect(h.rendered).toBe(1)
    h.send({ type: 'ready', nonce: h.nonce })
    expect(h.failed).toEqual(['moved'])
    expect(h.posted).toHaveLength(1)
    expect(h.frame.disposed).toBe(true)
  })

  test('rendered のたびに中身の高さを知らせる。渡す前と、捨てた後の分は捨てる', () => {
    const h = mount()
    h.send({ type: 'rendered', nonce: h.nonce, height: 7 })
    h.send({ type: 'ready', nonce: h.nonce })
    h.send({ type: 'rendered', nonce: h.nonce, height: 640 })
    h.send({ type: 'rendered', nonce: h.nonce, height: 2764 })
    expect([h.rendered, h.heights]).toEqual([1, [640, 2764]])
    h.frame.dispose()
    h.send({ type: 'rendered', nonce: h.nonce, height: 9 })
    expect(h.heights).toEqual([640, 2764])
  })

  test('印の違う ready は、渡す前でも「移動した」', () => {
    const h = mount()
    h.send({ type: 'ready', nonce: 'f'.repeat(32) })
    expect(h.failed).toEqual(['moved'])
    expect(h.posted).toEqual([])
  })

  test('2回目の読み込みは「移動した」', () => {
    const h = mount()
    h.frame.element.dispatchEvent(new Event('load'))
    expect(h.failed).toEqual([])
    h.frame.element.dispatchEvent(new Event('load'))
    expect(h.failed).toEqual(['moved'])
  })

  test('大きすぎるソースは渡さない', () => {
    const h = mount('x'.repeat(1024 * 1024 + 1))
    h.send({ type: 'ready', nonce: h.nonce })
    expect(h.posted).toEqual([])
    expect(h.failed).toEqual(['too_large'])
  })
})

describe('信用しない知らせ', () => {
  test('ほかの窓・オリジンの付いた知らせ・印の違う知らせ・知らない種類は捨てる', () => {
    const h = mount()
    const other = mount()
    h.send({ type: 'ready', nonce: h.nonce }, { source: window })
    h.send({ type: 'ready', nonce: h.nonce }, { source: other.win })
    h.send({ type: 'ready', nonce: h.nonce }, { origin: ORIGIN })
    h.send({ type: 'ready', nonce: h.nonce }, { origin: 'https://app.example.com' })
    expect(h.posted).toEqual([])
    h.send({ type: 'ready', nonce: h.nonce })
    h.send({ type: 'error', nonce: 'a'.repeat(32), message: 'x' })
    h.send({ type: 'open_link', nonce: h.nonce, url: 'javascript:alert(1)' })
    h.send({ type: 'open_link', nonce: h.nonce, url: 'https://user:pw@example.com/' })
    h.send({ type: 'navigate', nonce: h.nonce, url: 'https://example.com/' })
    h.send('<img src=x onerror=alert(1)>')
    expect(h.errors).toEqual([])
    expect(h.links).toEqual([])
    expect(h.failed).toEqual([])
  })

  test('渡す前の error・open_link・rendered は捨てる', () => {
    const h = mount()
    h.send({ type: 'error', nonce: h.nonce, message: 'early' })
    h.send({ type: 'open_link', nonce: h.nonce, url: 'https://example.com/' })
    h.send({ type: 'rendered', nonce: h.nonce, height: 1 })
    expect([h.errors, h.links, h.rendered]).toEqual([[], [], 0])
  })

  test('error は文字のまま 2,000 字で切り、100 通まで。リンクは http・https だけ', () => {
    const h = mount()
    h.send({ type: 'ready', nonce: h.nonce })
    h.send({ type: 'error', nonce: h.nonce, message: `<b>${'y'.repeat(3000)}` })
    expect(h.errors[0]).toHaveLength(2000)
    expect(h.errors[0].startsWith('<b>')).toBe(true)
    for (let i = 0; i < 150; i++) h.send({ type: 'error', nonce: h.nonce, message: String(i) })
    expect(h.errors).toHaveLength(100)
    h.send({ type: 'open_link', nonce: h.nonce, url: 'https://example.com/a?b=1' })
    expect(h.links).toEqual(['https://example.com/a?b=1'])
  })

  test('捨てた枠からの知らせは、もう届かない', () => {
    const h = mount()
    h.send({ type: 'ready', nonce: h.nonce })
    h.frame.dispose()
    h.send({ type: 'error', nonce: h.nonce, message: 'after' })
    h.send({ type: 'open_link', nonce: h.nonce, url: 'https://example.com/' })
    h.send({ type: 'ready', nonce: h.nonce })
    expect([h.errors, h.links, h.failed]).toEqual([[], [], []])
  })
})

describe('応答しない枠の見張り（P3）', () => {
  test('ready が来ない・rendered が来ないと「応答していません」で捨てる', async () => {
    const a = mount('<p>a</p>', 30)
    await Bun.sleep(60)
    expect(a.failed).toEqual(['unresponsive'])
    expect(a.frame.disposed).toBe(true)

    const b = mount('<p>b</p>', 30)
    b.send({ type: 'ready', nonce: b.nonce })
    await Bun.sleep(60)
    expect(b.failed).toEqual(['unresponsive'])
  })

  test('rendered が来たら、見張りは止まる', async () => {
    const h = mount('<p>c</p>', 30)
    h.send({ type: 'ready', nonce: h.nonce })
    h.send({ type: 'rendered', nonce: h.nonce, height: 5 })
    await Bun.sleep(60)
    expect(h.failed).toEqual([])
    expect(h.frame.disposed).toBe(false)
  })
})
