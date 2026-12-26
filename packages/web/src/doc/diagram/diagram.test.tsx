// T2b-12: 文書の図とグラフ（画面の側）。グラフの絵、図の代わりの文字、中身のオリジンが無い配置、覚え、書き出しの置き換え、
// 読むだけの画面の塊。枠そのもの（本物の中身の Worker）は、e2e/doc-diagrams.spec.ts。
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setLocale } from '@/i18n'
import type { ExportDoc } from '../export/model'
import { DIAGRAM_KEY_PREFIX, exportDiagrams } from '../export/diagrams'
import { DiagramBlock } from './block'
import type { FrameImage, FrameRenderInput } from './frame'
import {
  CACHE_MAX_CHARS,
  cacheStats,
  chartResult,
  contentOrigin,
  mermaidAlt,
  mermaidResult,
  seedContentOrigin,
  setContentOriginForTest,
  svgDataUrl,
} from './render'

beforeEach(() => {
  localStorage.clear()
  setLocale('ja')
})
afterEach(() => setContentOriginForTest(undefined))

const decode = (src: string) => decodeURIComponent(src.slice(src.indexOf(',') + 1))

describe('グラフ（本体の中で、自前の SVG）', () => {
  test('data:image/svg+xml の絵、alt と表、飛ばしたセルの知らせ', () => {
    const r = chartResult('type: bar\ntitle: 売上\n| 月 | A |\n|---|---|\n| 1月 | 10 |\n| 2月 | なし |', 'light')
    if (!r.ok) throw new Error('not ok')
    expect(r.src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    expect(r.alt).toBe('棒グラフ: 売上 (A). 2: 1月, 2月')
    expect(r.table?.rows).toEqual([
      ['1月', '10'],
      ['2月', '（値なし）'],
    ])
    expect(r.note).toBe('数でないセルを 1 個、飛ばしました。')
  })
  test('描けないときは、理由の言葉', () => {
    expect(chartResult('a,b\nx,y', 'light')).toEqual({ ok: false, message: '描ける数がありません。2列目から後に、数を入れてください。' })
    expect(chartResult('type: radar\na,b\nx,1', 'dark')).toEqual({
      ok: false,
      message: '種類は bar（棒）・line（折れ線）・pie（円）のどれかにしてください。',
    })
  })
  test('暗い画面では、明るい文字の色', () => {
    const r = chartResult('k,v\na,1', 'dark')
    if (!r.ok) throw new Error('not ok')
    expect(decode(r.src)).toContain('#f5f5f5')
  })
})

describe('図（中身のオリジンの枠）', () => {
  test('代わりの文字: accTitle・accDescr。無ければ種類', () => {
    expect(mermaidAlt('flowchart LR\n  accTitle: 申し込みの流れ\n  accDescr: 受付から発送まで\n  A-->B')).toBe(
      '図（flowchart）: 申し込みの流れ: 受付から発送まで',
    )
    expect(mermaidAlt('%% comment\nsequenceDiagram\nA->>B: hi')).toBe('図（sequenceDiagram）')
    expect(mermaidAlt('---\ntitle: x\n---\ntimeline\n2020 : a')).toBe('図（timeline）')
  })
  test('中身のオリジンが無い配置: 枠を立てず、「設定されていない」', async () => {
    let framed = 0
    const r = await mermaidResult('flowchart LR\nA-->B', 'light', new AbortController().signal, {
      origin: async () => null,
      frame: async () => {
        framed++
        return { ok: false, reason: 'error' }
      },
    })
    expect(framed).toBe(0)
    expect(r).toEqual({ ok: false, message: expect.stringContaining('設定されていない') })
  })
  test('枠の答えを言葉にする。描けた絵は覚えて、同じ文・同じ色の組では枠を立てない', async () => {
    const seen: FrameRenderInput[] = []
    const answers: FrameImage[] = [
      { ok: false, reason: 'timeout' },
      { ok: false, reason: 'moved' },
      { ok: false, reason: 'error', message: 'Parse error on line 2' },
      { ok: true, svg: '<svg/>', width: 10, height: 20 },
    ]
    const deps = {
      origin: async () => 'http://127.0.0.1:9',
      frame: async (input: FrameRenderInput) => {
        seen.push(input)
        return answers.shift() as FrameImage
      },
    }
    const s = new AbortController().signal
    const src = `graph TD\nX-->${Math.random()}`
    expect(await mermaidResult(src, 'light', s, deps)).toEqual({ ok: false, message: expect.stringContaining('時間') })
    expect(await mermaidResult(src, 'light', s, deps)).toEqual({ ok: false, message: expect.stringContaining('移動') })
    expect(await mermaidResult(src, 'light', s, deps)).toEqual({
      ok: false,
      message: '図を描けませんでした: Parse error on line 2',
    })
    const ok = await mermaidResult(src, 'light', s, deps)
    expect(ok).toEqual({ ok: true, src: svgDataUrl('<svg/>'), width: 10, height: 20, alt: '図（graph）' })
    expect(await mermaidResult(src, 'light', s, deps)).toEqual(ok)
    expect(seen).toHaveLength(4)
    expect(seen[0]).toMatchObject({ contentOrigin: 'http://127.0.0.1:9', source: src, theme: 'light' })
    await mermaidResult(src, 'dark', s, { ...deps, frame: async (i) => {
        seen.push(i)
        return { ok: false, reason: 'timeout' }
      },
    })
    expect(seen).toHaveLength(5)
  })
  test('/api/config の contentOrigin: 形の違う値・本体と同じオリジンは使わない', async () => {
    const cfg = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch
    setContentOriginForTest(undefined)
    expect(await contentOrigin(cfg({ contentOrigin: 'https://content.example.net' }))).toBe('https://content.example.net')
    for (const bad of ['javascript:alert(1)', 'https://*.example.net', 'https://c.example.net/x', 'http://evil.test', 42]) {
      setContentOriginForTest(undefined)
      expect(await contentOrigin(cfg({ contentOrigin: bad }))).toBeNull()
    }
    setContentOriginForTest(undefined)
    expect(await contentOrigin((async () => new Response('x', { status: 500 })) as unknown as typeof fetch)).toBeNull()
  })
  test('公開リンクの答えの値: /api/config を読まずに使う。前に読めなかった後でも効く。確かめ方は同じ', async () => {
    const never = (async () => {
      throw new Error('must not be called')
    }) as unknown as typeof fetch
    expect(await contentOrigin(never)).toBeNull() // 読めなかった（Access の後ろ）
    seedContentOrigin('https://content.example.net')
    expect(await contentOrigin(never)).toBe('https://content.example.net')
    for (const bad of [null, 'javascript:alert(1)', 'https://c.example.net/x', 42]) {
      seedContentOrigin(bad)
      expect(await contentOrigin(never)).toBeNull()
    }
  })
})

describe('覚えの上限', () => {
  test('合計の字数が上限を越えたら、古いものから忘れる。1枚で上限を越える絵は覚えない', async () => {
    const big = `<svg>${'a'.repeat(7_000_000)}</svg>`
    let framed = 0
    const deps = {
      origin: async () => 'http://127.0.0.1:9',
      frame: async (): Promise<FrameImage> => {
        framed++
        return { ok: true, svg: big, width: 1, height: 1 }
      },
    }
    const s = new AbortController().signal
    for (let i = 0; i < 5; i++) await mermaidResult(`graph TD\nbig${i}-${Math.random()}`, 'light', s, deps)
    expect(framed).toBe(5)
    expect(cacheStats().chars).toBeLessThanOrEqual(CACHE_MAX_CHARS)
    const huge = { ...deps, frame: async (): Promise<FrameImage> => ({ ok: true, svg: `<svg>${'b'.repeat(CACHE_MAX_CHARS)}`, width: 1, height: 1 }) }
    const before = cacheStats()
    await mermaidResult(`graph TD\nhuge-${Math.random()}`, 'light', s, huge)
    expect(cacheStats()).toEqual(before)
  })
})

describe('書き出し: 図とグラフを絵（PNG）の節に置き換える', () => {
  const doc = (nodes: ExportDoc['tabs'][0]['nodes']): ExportDoc => ({ title: 't', tabs: [{ title: 'a', nodes }] })
  const code = (language: string, text: string) => ({
    type: 'codeBlock',
    attrs: { language },
    content: text ? [{ type: 'text', text }] : [],
  })
  test('描けたものは画像の節、描けないもの・空は文のまま（数える）。入れ子の中も。同じ文は1回だけ描く', async () => {
    const calls: string[] = []
    const out = await exportDiagrams(
      doc([
        code('mermaid', 'A'),
        code('js', 'x'),
        { type: 'bulletList', content: [{ type: 'listItem', content: [code('chart', 'k,v\na,1')] }] },
        code('mermaid', 'bad'),
        code('mermaid', 'A'),
        code('chart', ''),
      ]),
      {
        render: async (kind, source) => {
          calls.push(`${kind}:${source}`)
          return source === 'bad'
            ? { ok: false, message: 'x' }
            : { ok: true, src: svgDataUrl('<svg/>'), width: 4, height: 2, alt: `${kind}-alt` }
        },
        toPng: async (_src, width, height) => ({ bytes: new Uint8Array([1]), type: 'png', width, height }),
      },
    )
    const nodes = out.doc.tabs[0]!.nodes
    expect(nodes[0]).toEqual({ type: 'image', attrs: { attachment: `${DIAGRAM_KEY_PREFIX}0`, alt: 'mermaid-alt' } })
    expect(nodes[1]).toEqual(code('js', 'x'))
    expect(nodes[2]!.content![0]!.content![0]).toEqual({
      type: 'image',
      attrs: { attachment: `${DIAGRAM_KEY_PREFIX}1`, alt: 'chart-alt' },
    })
    expect(nodes[3]).toEqual(code('mermaid', 'bad'))
    expect(nodes[4]).toEqual(nodes[0])
    expect(nodes[5]).toEqual(code('chart', ''))
    expect(out.skipped).toBe(1)
    expect([...out.images.keys()]).toEqual([`${DIAGRAM_KEY_PREFIX}0`, `${DIAGRAM_KEY_PREFIX}1`])
    expect(calls).toEqual(['mermaid:A', 'chart:k,v\na,1', 'mermaid:bad'])
  })
  test('SVG のままは入れない（data:image/svg+xml 以外の答え、PNG にできないものは、文のまま）', async () => {
    const out = await exportDiagrams(doc([code('mermaid', 'A'), code('mermaid', 'B')]), {
      render: async (_k, s) =>
        s === 'A'
          ? { ok: true, src: 'data:image/png;base64,AAAA', width: 1, height: 1, alt: 'a' }
          : { ok: true, src: svgDataUrl('<svg/>'), width: 1, height: 1, alt: 'b' },
      toPng: async () => null,
    })
    expect(out.doc.tabs[0]!.nodes.map((n) => n.type)).toEqual(['codeBlock', 'codeBlock'])
    expect(out.skipped).toBe(2)
    expect(out.images.size).toBe(0)
  })
})

describe('読むだけの画面の塊', () => {
  test('グラフ: 絵と alt。「文を見る」で文を開く', async () => {
    render(<DiagramBlock kind="chart" source={'type: pie\nk,v\nA,1\nB,3'} />)
    const img = await screen.findByRole('img')
    expect(img.getAttribute('alt')).toContain('円グラフ')
    expect(img.getAttribute('src')?.startsWith('data:image/svg+xml')).toBe(true)
    const toggle = screen.getByRole('button', { name: '文を見る' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: '文を閉じる' }).getAttribute('aria-expanded')).toBe('true')
  })
  test('図: 中身のオリジンが無い配置では、理由と文を出す（文字として）', async () => {
    setContentOriginForTest(null)
    const { container } = render(<DiagramBlock kind="mermaid" source={'flowchart LR\n<img src=x onerror=alert(1)>'} />)
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('設定されていない'))
    const block = container.querySelector('.doc-diagram') as HTMLElement
    expect(block.dataset.state).toBe('error')
    expect(block.dataset.source).toBe('open')
    expect(container.querySelector('pre code')?.textContent).toBe('flowchart LR\n<img src=x onerror=alert(1)>')
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('button', { name: 'もう一度描く' })).toBeTruthy()
  })
})
