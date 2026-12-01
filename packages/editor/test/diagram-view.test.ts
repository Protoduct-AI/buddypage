// T2b-12: 図とグラフの塊の描き方（diagram-view.ts）。絵は `data:image/` の URL だけ、描けないときは文を見せる、
// 文が変わったら静かになってから描き直す、ふつうのコードの塊は今までの形のまま、描いても文書は変わらない。
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import * as Y from 'yjs'
import { createDocEditor, type DiagramOptions, type DiagramResult, type DocEditorOptions } from '../src/browser'
import { editorOf } from '../src/internal'
import { parseMarkdown } from '../src/markdown'
import { assignIds } from '../src/model'
import { addTab, tabBody } from '../src/tabs'
import { docModel } from '../src/yjs'
import { installDom } from './helpers/dom'

beforeAll(() => installDom())
const cleanup: (() => void)[] = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

const PNG = 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function diagrams(answer: (kind: string, source: string) => DiagramResult | Promise<DiagramResult>) {
  const calls: { kind: string; source: string; signal: AbortSignal }[] = []
  const opts: DiagramOptions = {
    render: async (kind, source, signal) => {
      calls.push({ kind, source, signal })
      return answer(kind, source)
    },
    labels: {
      kind: (k) => (k === 'mermaid' ? '図' : 'グラフ'),
      loading: '描いています',
      showSource: '文を見る',
      hideSource: '文を閉じる',
      retry: 'もう一度描く',
      empty: '空です',
    },
    delayMs: 30,
  }
  return { opts, calls }
}

function open(markdown: string, opts: Partial<DocEditorOptions> = {}) {
  const doc = new Y.Doc()
  const tabId = addTab(doc, 'one')
  docModel.insert(tabBody(doc, tabId), 0, assignIds(parseMarkdown(markdown)))
  const element = document.createElement('div')
  document.body.appendChild(element)
  const ed = createDocEditor({ element, doc, tabId, label: '本文', ...opts })
  cleanup.push(() => {
    ed.destroy()
    element.remove()
  })
  return { ed, doc, tabId, element, pm: editorOf.get(ed)! }
}

describe('図の塊', () => {
  test('mermaid・chart の塊は、絵と文の形。絵は data: の画像、alt つき', async () => {
    const d = diagrams((kind) => ({ ok: true, src: PNG, width: 100, height: 50, alt: `${kind} の絵` }))
    const t = open('```mermaid\nflowchart LR\nA-->B\n```\n\n```chart\nk,v\na,1\n```', { diagrams: d.opts })
    await sleep(0)
    const blocks = [...t.element.querySelectorAll('.doc-diagram')] as HTMLElement[]
    expect(blocks.map((b) => b.dataset.kind)).toEqual(['mermaid', 'chart'])
    expect(blocks.map((b) => b.dataset.state)).toEqual(['ready', 'ready'])
    const img = blocks[0]!.querySelector('img')!
    expect(img.getAttribute('src')).toBe(PNG)
    expect(img.alt).toBe('mermaid の絵')
    expect(d.calls.map((c) => [c.kind, c.source])).toEqual([
      ['mermaid', 'flowchart LR\nA-->B'],
      ['chart', 'k,v\na,1'],
    ])
    // 文は、直せる欄（contentDOM）として残る。
    expect(blocks[0]!.querySelector('pre.doc-diagram-source code')?.textContent).toBe('flowchart LR\nA-->B')
  })

  test('data:image/ でない URL は描かない（javascript:・https:・data:text/html）。描けない扱いで、文を開く', async () => {
    for (const src of ['javascript:alert(1)', 'https://evil.example/x.svg', 'data:text/html,<script>x</script>']) {
      const d = diagrams(() => ({ ok: true, src, width: 1, height: 1, alt: 'x' }))
      const t = open('```mermaid\nA\n```', { diagrams: d.opts })
      await sleep(0)
      const block = t.element.querySelector('.doc-diagram') as HTMLElement
      expect(block.dataset.state).toBe('error')
      expect(block.dataset.source).toBe('open')
      expect(t.element.querySelector('img')?.getAttribute('src') ?? null).toBeNull()
    }
  })

  test('描けないときは、理由を文字として出し、文を開いて、もう一度描くボタンを出す', async () => {
    let fail = true
    const d = diagrams(() => (fail ? { ok: false, message: '<b>Parse error</b> on line 1' } : { ok: true, src: PNG, width: 1, height: 1, alt: 'ok' }))
    const t = open('```mermaid\nnot a diagram\n```', { diagrams: d.opts })
    await sleep(0)
    const block = t.element.querySelector('.doc-diagram') as HTMLElement
    expect(block.dataset.state).toBe('error')
    expect(block.dataset.source).toBe('open')
    const status = block.querySelector('.doc-diagram-status')!
    expect(status.textContent).toBe('<b>Parse error</b> on line 1')
    expect(status.querySelector('b')).toBeNull()
    expect(status.getAttribute('role')).toBe('status')
    const retry = block.querySelector('.doc-diagram-retry') as HTMLButtonElement
    expect(retry.hidden).toBe(false)
    fail = false
    retry.click()
    await sleep(0)
    expect(block.dataset.state).toBe('ready')
    expect(retry.hidden).toBe(true)
  })

  test('文を直したら、静かになってから1回だけ描き直す。前の描き直しは止める', async () => {
    const d = diagrams(() => ({ ok: true, src: PNG, width: 1, height: 1, alt: 'a' }))
    const t = open('```mermaid\nA\n```', { diagrams: d.opts })
    await sleep(0)
    expect(d.calls).toHaveLength(1)
    const end = t.pm.state.doc.firstChild!.nodeSize - 1
    t.pm.commands.insertContentAt(end, 'B')
    t.pm.commands.insertContentAt(end + 1, 'C')
    await sleep(5)
    expect(d.calls).toHaveLength(1)
    await sleep(60)
    expect(d.calls).toHaveLength(2)
    expect(d.calls[1]!.source).toBe('ABC')
  })

  test('遅い答えは、新しい描き直しが始まったら使わない', async () => {
    const answers: ((r: DiagramResult) => void)[] = []
    const d = diagrams(() => new Promise<DiagramResult>((r) => answers.push(r)))
    const t = open('```mermaid\nA\n```', { diagrams: d.opts })
    t.ed.refreshDiagrams()
    expect(d.calls[0]!.signal.aborted).toBe(true)
    answers[0]!({ ok: true, src: 'data:image/svg+xml;charset=utf-8,old', width: 1, height: 1, alt: 'old' })
    answers[1]!({ ok: true, src: PNG, width: 1, height: 1, alt: 'new' })
    await sleep(0)
    expect(t.element.querySelector('img')!.alt).toBe('new')
  })

  test('グラフの表は、隠した表として読み上げに出す（文字として）', async () => {
    const d = diagrams(() => ({
      ok: true,
      src: PNG,
      width: 1,
      height: 1,
      alt: 'g',
      table: { head: ['月', '<i>A</i>'], rows: [['1', '10']] },
      note: '数でないセルを 1 個、飛ばしました。',
    }))
    const t = open('```chart\nk,v\n```', { diagrams: d.opts })
    await sleep(0)
    const table = t.element.querySelector('.doc-diagram table.sr-only')!
    expect([...table.querySelectorAll('th')].map((e) => e.textContent)).toEqual(['月', '<i>A</i>', '1'])
    expect(table.querySelector('i')).toBeNull()
    expect(t.element.querySelector('.doc-diagram-note')?.textContent).toBe('数でないセルを 1 個、飛ばしました。')
  })

  test('空の塊は描かずに、案内を出す', async () => {
    const d = diagrams(() => ({ ok: true, src: PNG, width: 1, height: 1, alt: 'a' }))
    const t = open('```mermaid\n```', { diagrams: d.opts })
    await sleep(0)
    expect(d.calls).toHaveLength(0)
    expect((t.element.querySelector('.doc-diagram') as HTMLElement).dataset.state).toBe('empty')
  })

  test('読むだけの画面: 「文を見る」で開け閉めできる（aria-expanded）', async () => {
    const d = diagrams(() => ({ ok: true, src: PNG, width: 1, height: 1, alt: 'a' }))
    const t = open('```mermaid\nA\n```', { diagrams: d.opts, editable: false })
    await sleep(0)
    const block = t.element.querySelector('.doc-diagram') as HTMLElement
    const toggle = block.querySelector('.doc-diagram-toggle') as HTMLButtonElement
    expect(block.dataset.source).toBe('closed')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    toggle.click()
    expect(block.dataset.source).toBe('open')
    expect(toggle.textContent).toBe('文を閉じる')
    expect(toggle.getAttribute('aria-controls')).toBe(block.querySelector('pre')!.id)
  })

  test('ふつうのコードの塊は、今までと同じ形（pre > code.language-…）。描く関数は呼ばない', async () => {
    const d = diagrams(() => ({ ok: true, src: PNG, width: 1, height: 1, alt: 'a' }))
    const withDiagrams = open('```js\nlet a = 1\n```', { diagrams: d.opts })
    const without = open('```js\nlet a = 1\n```')
    await sleep(0)
    expect(d.calls).toHaveLength(0)
    const html = (e: HTMLElement) => e.querySelector('.ProseMirror')!.innerHTML.replace(/data-id="[^"]+"/g, 'data-id')
    const a = html(withDiagrams.element)
    const b = html(without.element)
    expect(a).toContain('data-id')
    expect(a).toBe(b)
  })

  test('描いても、文書（部屋に送る Yjs）は変わらない', async () => {
    const d = diagrams(() => ({ ok: true, src: PNG, width: 1, height: 1, alt: 'a' }))
    const t = open('```mermaid\nA\n```\n\n```chart\nk,v\na,1\n```', { diagrams: d.opts })
    let updates = 0
    t.doc.on('update', () => updates++)
    await sleep(0)
    t.ed.refreshDiagrams()
    await sleep(0)
    expect(updates).toBe(0)
  })
})
