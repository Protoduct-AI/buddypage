// TG-5: HTML のスライドの枠（frame.ts）の守り。枠の中身（本物の /slide.html）は e2e/slides-html.spec.ts。
// ここでは、枠の窓から来たふりの知らせを本体の窓に送り、受ける・捨てるの決まりを確かめる。
import { afterEach, describe, expect, test } from 'bun:test'
import { NONCE_PATTERN, type SlideMessage } from '@app/content/slide/protocol'
import { DEFAULT_THEME } from '@app/slides'
import { type ShowKey, type SlideFrame, type SlideFrameFailure, type SlideRendered, mountSlideFrame } from './frame'

const ORIGIN = 'http://127.0.0.1:9'

interface Harness {
  frame: SlideFrame
  nonce: string
  win: Window
  posted: SlideMessage[]
  rendered: SlideRendered[]
  errors: string[]
  keys: ShowKey[]
  links: string[]
  failed: SlideFrameFailure[]
  adjust: string[]
  send(data: unknown, opts?: { origin?: string; source?: unknown }): void
  ready(): void
}

const mounted: SlideFrame[] = []
afterEach(() => {
  for (const f of mounted.splice(0)) f.dispose()
  document.body.innerHTML = ''
})

const content = (html = '<h1>やあ</h1>', colors = DEFAULT_THEME.colors) => ({
  html,
  colors,
  css: '',
  vars: {},
  images: [],
})

function mount(timeoutMs = 10_000, mode: 'show' | 'edit' | 'adjust' = 'show'): Harness {
  const h = { posted: [], rendered: [], errors: [], keys: [], links: [], failed: [], adjust: [] } as unknown as Harness
  const win = { postMessage: (data: SlideMessage) => h.posted.push(data) } as unknown as Window
  const parent = document.createElement('div')
  parent.append = ((el: HTMLIFrameElement) => {
    Object.defineProperty(el, 'contentWindow', { value: win, configurable: true })
  }) as typeof parent.append
  const frame = mountSlideFrame({
    contentOrigin: ORIGIN,
    parent,
    title: 'スライド 1: 題',
    mode,
    timeoutMs,
    events: {
      onRendered: (r) => h.rendered.push(r),
      onError: (m) => h.errors.push(m),
      onKey: (k) => h.keys.push(k),
      onLink: (u) => h.links.push(u),
      onFailed: (r) => h.failed.push(r),
      onLayout: (seq, items) => h.adjust.push(`layout ${seq} ${items.length}`),
      onHit: (id, els) => h.adjust.push(`hit ${id} ${els.join(',')}`),
      onText: (c) => h.adjust.push(`text ${c.seq} ${c.run} ${c.before}>${c.after}`),
      onBusy: (on) => h.adjust.push(`busy ${on}`),
      onTextEnd: (seq) => h.adjust.push(`text_end ${seq}`),
      onEditKey: (k) => h.adjust.push(`key ${k}`),
      onPreview: () => h.adjust.push('preview'),
    },
  })
  mounted.push(frame)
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
  h.ready = () => h.send({ type: 'ready', nonce: h.nonce })
  return h
}

const removed = { scripts: 1, external: 2, missing: 0 }

describe('枠の属性', () => {
  test('sandbox は allow-scripts だけ、allow は空、referrer なし、/slide.html と枠ごとの印、題', () => {
    const h = mount()
    const el = h.frame.element
    expect(el.getAttribute('sandbox')).toBe('allow-scripts')
    expect(el.getAttribute('allow')).toBe('')
    expect(el.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(el.src.startsWith(`${ORIGIN}/slide.html#`)).toBe(true)
    expect(NONCE_PATTERN.test(h.nonce)).toBe(true)
    expect(el.title).toBe('スライド 1: 題')
    expect(mount().nonce).not.toBe(h.nonce)
  })
})

describe('描く', () => {
  test('ready の前の描きは覚えておき、ready で最後の1つだけ送る。描き直しは同じ枠で seq を進める', () => {
    const h = mount()
    h.frame.render(content('<p>1</p>'))
    h.frame.render(content('<p>2</p>'))
    expect(h.posted).toHaveLength(0)
    h.ready()
    expect(h.posted).toHaveLength(1)
    expect(h.posted[0]).toMatchObject({ type: 'slide', nonce: h.nonce, seq: 0, mode: 'show', html: '<p>2</p>' })
    h.send({ type: 'rendered', nonce: h.nonce, seq: 0, overflow: true, removed })
    expect(h.rendered).toEqual([{ overflow: true, removed }])
    h.frame.render(content('<p>3</p>'))
    expect(h.posted[1]).toMatchObject({ seq: 1, html: '<p>3</p>' })
  })

  test('<bp-chart> は、送る写しの中で、テーマの色の SVG になる（TJ-3 の描く道。枠の中では描かない）', () => {
    const h = mount()
    const src = '<h1>T</h1><bp-chart highlight="b">k,v\na,1\nb,2\n</bp-chart>'
    h.frame.render(content(src, { ...DEFAULT_THEME.colors, accent: '#c2410c' }))
    h.ready()
    const html = (h.posted[0] as { html: string }).html
    expect(html.startsWith('<h1>T</h1><bp-chart highlight="b"><svg ')).toBe(true)
    expect(html).toContain('fill="#c2410c"')
    expect(html).not.toContain('<script')
    // 描けない塊は、言葉と文字で見せる（枠は落とさない）。
    h.frame.render(content('<bp-chart>type: radar</bp-chart>'))
    expect((h.posted[1] as { html: string }).html).toContain('type: radar')
    expect(h.failed).toEqual([])
  })

  test('古い seq の答え・2回目の答えは使わない', () => {
    const h = mount()
    h.ready()
    h.frame.render(content('<p>1</p>'))
    h.frame.render(content('<p>2</p>'))
    h.send({ type: 'rendered', nonce: h.nonce, seq: 0, overflow: false, removed })
    expect(h.rendered).toHaveLength(0)
    h.send({ type: 'error', nonce: h.nonce, seq: 1, message: 'だめ' })
    h.send({ type: 'rendered', nonce: h.nonce, seq: 1, overflow: false, removed })
    expect(h.errors).toEqual(['だめ'])
    expect(h.rendered).toHaveLength(0)
  })

  test('渡せない大きさの中身は too_large で枠を捨てる', () => {
    const h = mount()
    h.ready()
    h.frame.render(content('x'.repeat(1024 * 1024 + 1)))
    expect(h.failed).toEqual(['too_large'])
    expect(h.frame.disposed).toBe(true)
  })
})

describe('知らせの守り', () => {
  test('ほかの窓・ほかのオリジン・違う印からの知らせは捨てる', () => {
    const h = mount()
    h.send({ type: 'ready', nonce: h.nonce }, { source: {} })
    h.send({ type: 'ready', nonce: h.nonce }, { origin: ORIGIN })
    h.frame.render(content())
    expect(h.posted).toHaveLength(0)
    h.ready()
    h.send({ type: 'key', nonce: '0'.repeat(32), key: 'next' })
    expect(h.keys).toHaveLength(0)
  })

  test('2回目の ready・印の違う ready・2回目の読み込みは、枠が移った印', () => {
    const a = mount()
    a.ready()
    a.ready()
    expect(a.failed).toEqual(['moved'])
    const b = mount()
    b.send({ type: 'ready', nonce: 'a'.repeat(32) })
    expect(b.failed).toEqual(['moved'])
    const c = mount()
    c.frame.element.dispatchEvent(new Event('load'))
    expect(c.failed).toHaveLength(0)
    c.frame.element.dispatchEvent(new Event('load'))
    expect(c.failed).toEqual(['moved'])
  })

  test('キーは見せる5つだけ、リンクは http・https・mailto だけ、どちらも ready の後', () => {
    const h = mount()
    h.send({ type: 'key', nonce: h.nonce, key: 'next' })
    expect(h.keys).toHaveLength(0)
    h.ready()
    for (const key of ['next', 'prev', 'first', 'last', 'close', 'undo']) h.send({ type: 'key', nonce: h.nonce, key })
    expect(h.keys).toEqual(['next', 'prev', 'first', 'last', 'close'])
    h.send({ type: 'open_link', nonce: h.nonce, url: 'javascript:alert(1)' })
    h.send({ type: 'open_link', nonce: h.nonce, url: 'https://example.com/a' })
    expect(h.links).toEqual(['https://example.com/a'])
  })

  test('edit の枠からのキー・リンクは使わない', () => {
    const h = mount(10_000, 'edit')
    h.ready()
    h.send({ type: 'key', nonce: h.nonce, key: 'next' })
    h.send({ type: 'open_link', nonce: h.nonce, url: 'https://example.com/' })
    expect(h.keys).toHaveLength(0)
    expect(h.links).toHaveLength(0)
  })
})

describe('見張り', () => {
  test('ready が来なければ unresponsive', async () => {
    const h = mount(20)
    await Bun.sleep(40)
    expect(h.failed).toEqual(['unresponsive'])
    expect(h.frame.disposed).toBe(true)
  })

  test('送ってから答えが来なければ unresponsive、答えが来れば止まる', async () => {
    const a = mount(30)
    a.ready()
    a.frame.render(content())
    await Bun.sleep(60)
    expect(a.failed).toEqual(['unresponsive'])
    const b = mount(30)
    b.ready()
    b.frame.render(content())
    b.send({ type: 'rendered', nonce: b.nonce, seq: 0, overflow: false, removed })
    await Bun.sleep(60)
    expect(b.failed).toHaveLength(0)
  })

  test('捨てた後は、知らせも見張りも来ない', async () => {
    const h = mount(20)
    h.frame.dispose()
    h.ready()
    await Bun.sleep(40)
    expect(h.failed).toHaveLength(0)
    expect(h.posted).toHaveLength(0)
  })
})

describe('微調整の枠（adjust。TG-6）', () => {
  test('送る直前に、その描きの seq で印を付けた写しを作る（グラフはその後に描く）', () => {
    const h = mount(10_000, 'adjust')
    const asked: number[] = []
    const annotate = (seq: number) => {
      asked.push(seq)
      return `<p><!--bp:${seq}:0-->x</p><bp-chart>k,v\na,1\n</bp-chart>`
    }
    h.frame.render({ ...content('<p>x</p>'), annotate })
    expect(asked).toEqual([])
    h.ready()
    h.frame.render({ ...content('<p>x</p>'), annotate })
    expect(asked).toEqual([0, 1])
    const html = (h.posted[1] as { html: string; mode: string }).html
    expect(html.startsWith('<p><!--bp:1:0-->x</p><bp-chart><svg ')).toBe(true)
    expect(h.posted[1]).toMatchObject({ mode: 'adjust', seq: 1 })
    expect(h.frame.seq).toBe(1)
  })

  test('layout・hit・text・busy・text_end・undo/redo は、今の seq のものだけを渡す', () => {
    const h = mount(10_000, 'adjust')
    h.ready()
    h.frame.render(content())
    h.frame.render(content())
    const n = h.nonce
    h.send({ type: 'rendered', nonce: n, seq: 1, overflow: false, removed })
    h.send({ type: 'layout', nonce: n, seq: 1, items: [] })
    h.send({ type: 'hit', nonce: n, seq: 1, id: 3, els: [2, 0] })
    h.send({ type: 'busy', nonce: n, seq: 1, on: true })
    h.send({ type: 'text', nonce: n, seq: 1, run: 0, before: 'a', after: 'ab' })
    h.send({ type: 'key', nonce: n, key: 'undo' })
    h.send({ type: 'key', nonce: n, key: 'next' })
    h.send({ type: 'text_end', nonce: n, seq: 1 })
    // 古い描き・ほかの窓・ほかの印は捨てる。
    h.send({ type: 'text', nonce: n, seq: 0, run: 0, before: 'a', after: 'x' })
    h.send({ type: 'text', nonce: n, seq: 1, run: 0, before: 'a', after: 'x' }, { source: {} })
    h.send({ type: 'text', nonce: n, seq: 1, run: 0, before: 'a', after: 'x' }, { origin: ORIGIN })
    expect(h.adjust).toEqual(['layout 1 0', 'hit 3 2,0', 'busy true', 'text 1 0 a>ab', 'key undo', 'text_end 1'])
    expect(h.keys).toEqual([])
  })

  test('show の枠は、adjust の知らせを使わず、hit・text_start も送らない', () => {
    const h = mount()
    h.ready()
    h.frame.render(content())
    h.send({ type: 'text', nonce: h.nonce, seq: 0, run: 0, before: 'a', after: 'b' })
    h.send({ type: 'key', nonce: h.nonce, key: 'undo' })
    h.frame.hit(1, 10, 10)
    h.frame.textStart(1)
    expect(h.adjust).toEqual([])
    expect(h.posted).toHaveLength(1)
  })

  test('hit・text_start は今の seq で送る。スライドの外の点は送らない', () => {
    const h = mount(10_000, 'adjust')
    h.frame.textStart(1)
    expect(h.posted).toHaveLength(0)
    h.ready()
    h.frame.render(content())
    h.frame.hit(7, 100, 200)
    h.frame.textStart(4, 100, 200)
    h.frame.textStart(4)
    h.frame.hit(8, -5000, 0)
    expect(h.posted.slice(1)).toEqual([
      { type: 'hit', nonce: h.nonce, seq: 0, id: 7, x: 100, y: 200 },
      { type: 'text_start', nonce: h.nonce, seq: 0, el: 4, x: 100, y: 200 },
      { type: 'text_start', nonce: h.nonce, seq: 0, el: 4 },
    ] as unknown as SlideMessage[])
  })

  test('preview は今の seq で送る。範囲の外の値・show の枠では送らない（TJ-4）', () => {
    const h = mount(10_000, 'adjust')
    expect(h.frame.preview(1, { translate: [1, 2] })).toBe(false)
    h.ready()
    h.frame.render(content())
    expect(h.frame.preview(1, { translate: [10, -20], width: 300 })).toBe(true)
    expect(h.frame.preview(null)).toBe(true)
    expect(h.frame.preview(1, { translate: [5000, 0] })).toBe(false)
    expect(h.frame.preview(1, { width: 1 })).toBe(false)
    expect(h.posted.slice(1)).toEqual([
      { type: 'preview', nonce: h.nonce, seq: 0, el: 1, set: { translate: [10, -20], width: 300 } },
      { type: 'preview', nonce: h.nonce, seq: 0, el: null },
    ] as unknown as SlideMessage[])
    // 送った時だけ知らせる（view の測り直しの待ちを止める）。
    expect(h.adjust.filter((a) => a === 'preview')).toHaveLength(2)
    const show = mount()
    show.ready()
    show.frame.render(content())
    expect(show.frame.preview(1, { left: 1 })).toBe(false)
    expect(show.posted).toHaveLength(1)
  })
})
