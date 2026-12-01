// T2a-13: 承認の画面に出す、前と後（doc/ops/preview.ts）。
import { describe, expect, test } from 'bun:test'
import type { DocNode } from '@app/editor'
import type { TabContent } from '../read/tabs'
import { PLACED_AFTER_MAX, previewOf, truncatePreview } from './preview'

const p = (id: string | null, text: string): DocNode => ({
  type: 'paragraph',
  attrs: { id },
  content: text ? [{ type: 'text', text }] : [],
})
const list = (id: string, items: [string, string][]): DocNode => ({
  type: 'bulletList',
  attrs: { id },
  content: items.map(([iid, text]) => ({ type: 'listItem', attrs: { id: iid }, content: [p(null, text)] })),
})
const tab = (...nodes: DocNode[]): TabContent[] => [{ id: 't1', title: '', nodes }]

describe('previewOf', () => {
  test('only the touched blocks, before and after, in document order; new and deleted blocks have one side', () => {
    const before = tab(p('a', '一'), p('b', '二'), p('c', '三'))
    const after = tab(p('a', '一'), p('b', '弐'), p('n', '新'))
    const out = previewOf(before, after, ['b', 'n', 'c'])
    expect(out.blocks).toEqual([
      { id: 'b', tab: 't1', before: '二', after: '弐' },
      { id: 'c', tab: 't1', before: '三', after: null },
      { id: 'n', tab: 't1', before: null, after: '新', placedAfter: '弐' },
    ])
    expect(out.chars).toBe(4)
  })

  test('a changed list item shows its whole list; links stay visible as Markdown', () => {
    const before = tab(
      list('L', [
        ['i1', 'りんご'],
        ['i2', 'みかん'],
      ]),
    )
    const after = tab(
      list('L', [
        ['i1', 'りんご'],
        ['i2', 'みかん'],
      ]),
    )
    ;(after[0]?.nodes[0]?.content?.[1]?.content?.[0] as DocNode).content = [
      { type: 'text', text: '危ない', marks: [{ type: 'link', attrs: { href: 'https://evil.example/x' } }] },
    ]
    const out = previewOf(before, after, ['i2'])
    expect(out.blocks).toHaveLength(1)
    expect(out.blocks[0]?.id).toBe('L')
    expect(out.blocks[0]?.after).toContain('[危ない](https://evil.example/x)')
  })

  test('a moved block with the same content is marked moved', () => {
    const out = previewOf(tab(p('a', '上'), p('b', '下')), tab(p('b', '下'), p('a', '上')), ['b'], ['b'])
    expect(out.blocks).toEqual([{ id: 'b', tab: 't1', before: '下', after: '下', moved: true, placedAfter: null }])
  })

  test('restore ("all"): every block that differs, and blocks without ids compared by content', () => {
    const before = tab(p('a', '同じ'), p('b', '今'), p(null, '消える'))
    const after = tab(p('a', '同じ'), p('b', '昔'), p(null, '戻る'))
    const out = previewOf(before, after, 'all')
    expect(out.blocks).toEqual([
      { id: 'b', tab: 't1', before: '今', after: '昔' },
      { id: null, tab: 't1', before: '消える', after: null },
      { id: null, tab: 't1', before: null, after: '戻る' },
    ])
  })

  test('truncation keeps whole blocks while they fit, cuts one long first block, and counts what was left out', () => {
    const before = tab(...Array.from({ length: 10 }, (_, i) => p(`b${i}`, 'あ'.repeat(10))))
    const after = tab(...Array.from({ length: 10 }, (_, i) => p(`b${i}`, 'い'.repeat(10))))
    const full = previewOf(before, after, 'all')
    const cut = truncatePreview(full, 45)
    expect(cut).toMatchObject({ truncated: true, omitted: 8 })
    expect(cut.blocks).toHaveLength(2)
    const one = truncatePreview(previewOf(tab(p('x', 'あ'.repeat(100))), tab(p('x', 'い'.repeat(100))), 'all'), 20)
    expect(one.blocks[0]?.before).toBe(`${'あ'.repeat(10)}…`)
    expect(one.omitted).toBe(0)
    expect(truncatePreview(full, 1000)).toBe(full)
  })

  test('the "goes after" text is cut to its first 200 characters', () => {
    const long = 'あ'.repeat(5000)
    const out = previewOf(tab(p('a', long)), tab(p('a', long), p('n', '小さな追加')), ['n'])
    expect(out.blocks).toEqual([
      { id: 'n', tab: 't1', before: null, after: '小さな追加', placedAfter: `${'あ'.repeat(PLACED_AFTER_MAX)}…` },
    ])
  })
})
